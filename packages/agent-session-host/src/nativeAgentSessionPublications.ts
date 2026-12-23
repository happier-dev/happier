import { isDeepStrictEqual } from 'node:util';

import type {
  AgentSessionRuntimeEvent,
  AgentSessionActiveInputBinding,
  AgentSessionActiveInputStatus,
  AgentSessionHostServices,
  AgentSessionModelsSnapshot,
  AgentSessionModelsSource,
  AgentSessionModesSnapshot,
  AgentSessionModesSource,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { readAcpSessionModeIntentFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { applyAcpSessionModeIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { projectAgentSessionModelsSnapshot } from '@happier-dev/plugin-sdk/agents/runtime';
import type { SessionMetadata } from '@happier-dev/protocol';
import { isProviderSourceModelCatalogConfidenceUsable } from '@happier-dev/protocol/rpc/providers';

type PublicationSession<TMetadata extends SessionMetadata, TAgentState> = Readonly<{
  updateMetadataAsCurrentPublisher?(updater: (current: TMetadata) => TMetadata): Promise<void> | void;
  updateAgentStateBestEffort(updater: (current: TAgentState) => TAgentState, reason: string): void;
}>;

export type NativeAgentSessionPublications = Readonly<{
  services: Pick<AgentSessionHostServices, 'models' | 'modes' | 'activeInput' | 'publishWorkStatus'>;
  modelsSource: AgentSessionModelsSource;
  modesSource: AgentSessionModesSource;
  readActiveInputBinding(): AgentSessionActiveInputBinding | null;
  publishRuntimeSteerStatus(supported: boolean, available: boolean, observedAt: number | 'open'): void;
  observeCatalogChange(event: Extract<AgentSessionRuntimeEvent, { kind: 'catalog-changed' }>, runtimeIncarnationId: string): void;
  dispose(): void;
}>;

export function createNativeAgentSessionPublications<
  TMetadata extends SessionMetadata,
  TAgentState extends { capabilities?: object | null | undefined },
>(params: Readonly<{
  /** Only the main Session owns the readiness projection; Run contexts pass null. */
  session: PublicationSession<TMetadata, TAgentState> | null;
  signal: AbortSignal;
  isCurrent(): boolean;
  supportsInFlightSteer: boolean;
}>): NativeAgentSessionPublications {
  let disposed = false;
  let activeInputBinding: AgentSessionActiveInputBinding | null = null;
  let workStatus: Parameters<NonNullable<AgentSessionHostServices['publishWorkStatus']>>[0] = null;
  const publishWorkStatus: NonNullable<AgentSessionHostServices['publishWorkStatus']> = (status) => {
    if (!isAvailable(status === null) || !params.session || status === workStatus) return;
    workStatus = status;
    params.session.updateAgentStateBestEffort(
      state => ({ ...state, workStatus: status }), 'native_agent_work_status',
    );
  };

  const isAvailable = (allowAborted = false): boolean => {
    if (disposed || !allowAborted && params.signal.aborted) return false;
    try {
      return params.isCurrent();
    } catch {
      return false;
    }
  };
  const assertAvailable = (): void => {
    if (!isAvailable()) {
      throw new Error('The native Agent session publication scope is retired or unavailable');
    }
  };
  // Both catalogs have the same one-live-source lifetime, not the same domain policy.
  const createCatalogPublication = <Snapshot,>(empty: Snapshot, project: (snapshot: Snapshot) => Snapshot) => {
    type Source = Readonly<{
      read(): Snapshot;
      subscribe(listener: (snapshot: Snapshot) => void): Readonly<{ dispose(): void | Promise<void> }>;
    }>;
    let snapshot = empty;
    let binding: Readonly<{ dispose(): void }> | null = null;
    const subscribers = new Set<(snapshot: Snapshot) => void>();
    const publish = (next: Snapshot): void => {
      snapshot = project(next);
      for (const subscriber of subscribers) subscriber(snapshot);
    };
    const source: Source = Object.freeze({
      read: () => snapshot,
      subscribe(listener) {
        subscribers.add(listener);
        listener(snapshot);
        return Object.freeze({ dispose: () => { subscribers.delete(listener); } });
      },
    });
    return Object.freeze({
      source,
      service: Object.freeze({
        bind(input: Source) {
          assertAvailable();
          if (binding) throw new Error('Native Agent session catalog already has an active publisher');
          let retired = false;
          let subscription: ReturnType<Source['subscribe']> | null = null;
          const current = Object.freeze({
            dispose() {
              if (retired) return;
              retired = true;
              void subscription?.dispose();
              subscription = null;
              if (binding !== current) return;
              binding = null;
              if (isAvailable()) publish(empty);
            },
          });
          const apply = (next: Snapshot): void => {
            if (retired || binding !== current || !isAvailable()) return;
            publish(next);
          };
          binding = current;
          try {
            apply(input.read());
            subscription = input.subscribe(apply);
            if (retired) { void subscription.dispose(); subscription = null; }
          } catch (error) {
            current.dispose();
            throw error;
          }
          return current;
        },
      }),
      dispose() {
        binding?.dispose();
        subscribers.clear();
      },
    });
  };
  const modelPublication = createCatalogPublication<AgentSessionModelsSnapshot>(Object.freeze({ models: null }), (snapshot) => {
    if (isProviderSourceModelCatalogConfidenceUsable(snapshot.catalogConfidence)) {
      return projectAgentSessionModelsSnapshot(snapshot);
    }
    const observed = snapshot.currentModelEvidence === 'provider_observed'
      || snapshot.currentModelEvidence === 'provider_selection_committed';
    const currentModel = observed ? (snapshot.currentModel?.id === snapshot.currentModelId
      ? snapshot.currentModel
      : snapshot.models?.find(model => model.id === snapshot.currentModelId)) : undefined;
    return projectAgentSessionModelsSnapshot({ ...snapshot, observedAt: 0, models: [], currentModel });
  });
  const modePublication = createCatalogPublication<AgentSessionModesSnapshot>(Object.freeze({ modes: null }), (snapshot) => Object.freeze({
    modes: snapshot.modes,
    ...(snapshot.observedAt === undefined ? {} : { observedAt: snapshot.observedAt }),
    ...(snapshot.currentModeId === undefined ? {} : { currentModeId: snapshot.currentModeId }),
  }));
  const projectActiveInputStatus = (
    supported: boolean,
    status: AgentSessionActiveInputStatus,
    reuseUnchangedStamp = false,
  ): void => {
    if (!params.session) return;
    params.session.updateAgentStateBestEffort(
      (state) => {
        const capabilities = {
          ...(state.capabilities ?? {}),
          inFlightSteer: supported,
          inFlightSteerSupported: supported,
          inFlightSteerAvailable: supported && status.steerAvailable,
          inFlightSteerUnavailableReason: supported
            ? status.steerUnavailableReason
            : 'backend_unsupported',
          inFlightSteerStateAt: status.stateUpdatedAtMs,
          terminalComposerDraftPresent: status.terminalComposerDraftPresent,
          terminalComposerClearSupported: status.terminalComposerClearSupported,
          inFlightConfigApplySupported: status.inFlightConfigurationApplySupported,
          pendingInputInterruptAndRunLocalId: status.pendingInputInterruptAndRunLocalId,
          pendingInputInterruptAndRunStateAt: status.pendingInputInterruptAndRunStateAt,
        };
        // Unsupported fallback observations reuse the existing timestamp when the published facts
        // are unchanged. Runtime opens and explicit publisher observations still publish fresh facts.
        const previous = state.capabilities;
        const previousAt = previous && 'inFlightSteerStateAt' in previous ? previous.inFlightSteerStateAt : undefined;
        if (reuseUnchangedStamp && typeof previousAt === 'number'
          && isDeepStrictEqual(previous, { ...capabilities, inFlightSteerStateAt: previousAt })) return state;
        return { ...state, capabilities };
      },
      'native_agent_active_input_status',
    );
  };

  const activeInput: AgentSessionHostServices['activeInput'] = Object.freeze({
    bind(binding) {
      assertAvailable();
      if (activeInputBinding) {
        throw new Error('Native Agent session active input already has an active publisher');
      }
      let bindingDisposed = false;
      activeInputBinding = binding;
      return Object.freeze({
        dispose() {
          if (bindingDisposed) return;
          bindingDisposed = true;
          if (activeInputBinding !== binding) return;
          activeInputBinding = null;
        },
      });
    },
    publishStatus(status) {
      assertAvailable();
      if (!activeInputBinding) {
        throw new Error('Native Agent active-input status requires an active session binding');
      }
      projectActiveInputStatus(params.supportsInFlightSteer, status);
    },
  });

  const dispose = (): void => {
    if (disposed) return;
    params.signal.removeEventListener('abort', dispose);
    publishWorkStatus(null);
    disposed = true;
    modelPublication.dispose();
    modePublication.dispose();
    activeInputBinding = null;
  };
  if (params.signal.aborted) dispose();
  else params.signal.addEventListener('abort', dispose, { once: true });

  return Object.freeze({
    services: Object.freeze({
      publishWorkStatus,
      models: modelPublication.service,
      modes: Object.freeze({
        ...modePublication.service,
        async complete(request: Parameters<NonNullable<AgentSessionHostServices['modes']['complete']>>[0]): Promise<void> {
          assertAvailable();
          if (typeof request?.modeId !== 'string' || !request.modeId.trim()
            || (request.consumedUpdatedAtMs !== undefined && !Number.isSafeInteger(request.consumedUpdatedAtMs))
            || Object.keys(request).some(key => key !== 'modeId' && key !== 'consumedUpdatedAtMs')) {
            throw new Error('Native mode completion requires a mode id and may include the consumed selection timestamp');
          }
          if (!params.session?.updateMetadataAsCurrentPublisher) {
            throw new Error('Native mode completion requires the current Session publisher');
          }
          await params.session.updateMetadataAsCurrentPublisher((metadata) => {
            assertAvailable();
            const intent = readAcpSessionModeIntentFromMetadata(metadata);
            if (intent?.modeId !== request.modeId || (request.consumedUpdatedAtMs !== undefined
              && intent.updatedAt !== request.consumedUpdatedAtMs)) return metadata;
            return applyAcpSessionModeIntentSessionMetadata(metadata, {
              v: 1, modeId: null, updatedAt: Math.max(Date.now(), intent.updatedAt + 1),
            });
          });
        },
      }),
      activeInput,
    }),
    observeCatalogChange(event: Extract<AgentSessionRuntimeEvent, { kind: 'catalog-changed' }>, runtimeIncarnationId: string) {
      if (!isAvailable() || !params.session) return;
      params.session.updateAgentStateBestEffort(state => ({ ...state,
        nativeCatalogChangesV1: { skills: `${runtimeIncarnationId}:${event.sequence}` },
      }), 'native_agent_catalog_change');
    },
    modelsSource: modelPublication.source,
    modesSource: modePublication.source,
    readActiveInputBinding: () => isAvailable() ? activeInputBinding : null,
    publishRuntimeSteerStatus(supported, available, observedAt) {
      if (!isAvailable() || activeInputBinding) return;
      projectActiveInputStatus(supported, {
        steerAvailable: available,
        steerUnavailableReason: null,
        stateUpdatedAtMs: observedAt === 'open' ? Date.now() : observedAt,
        terminalComposerDraftPresent: false,
        terminalComposerClearSupported: false,
        inFlightConfigurationApplySupported: false,
        pendingInputInterruptAndRunLocalId: null,
        pendingInputInterruptAndRunStateAt: null,
      }, !supported && observedAt !== 'open');
    },
    dispose,
  });
}
