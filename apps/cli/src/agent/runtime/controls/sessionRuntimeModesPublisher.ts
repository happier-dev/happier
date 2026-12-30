import { projectSessionRuntimeModes } from '@happier-dev/agent-session-host/sessionControlsMetadata';
import { resolveSessionModeKind } from '@happier-dev/agents/sessionModes';
import { applyAcpSessionModeIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';

import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import type { Metadata } from '@/api/types';
import { readSessionModesMetadata } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { AgentSessionModesSnapshot, AgentSessionModesSource } from '@happier-dev/plugin-sdk/agents/runtime';
import { applySessionControlsMetadata } from './publishSessionControlsMetadataBestEffort';

/** Apply native mode observations through the same metadata projection at startup and on push. */
export function applySessionRuntimeModes(metadata: Metadata, agentId: string, snapshot: AgentSessionModesSnapshot): Metadata {
  const previous = readSessionModesMetadata(metadata);
  const state = projectSessionRuntimeModes({ agentId, snapshot, previous });
  if (!state) return metadata;
  // Carry forward Plan entered before the host persisted native entries as explicit intents.
  const withPreviousHold = previous?.currentModeId && resolveSessionModeKind(metadata) === 'plan'
    && resolveSessionModeKind({ ...metadata, sessionModesV2: undefined }) !== 'plan'
    ? applyAcpSessionModeIntentSessionMetadata(metadata, { v: 1, modeId: previous.currentModeId, updatedAt: previous.updatedAt })
    : metadata;
  if (JSON.stringify(state) === JSON.stringify(metadata.sessionModesV2)) return withPreviousHold;
  const next = applySessionControlsMetadata(withPreviousHold, { sessionModesStateV2: state });
  if (!state.currentModeId || resolveSessionModeKind(withPreviousHold) === 'plan' || resolveSessionModeKind(next) !== 'plan') return next;
  // Keep the new inventory without treating a refresh of the same native mode as another entry.
  if (previous?.currentModeId === state.currentModeId) {
    return applySessionControlsMetadata(metadata, { sessionModesStateV2: { ...state, updatedAt: previous.updatedAt } });
  }
  return applyAcpSessionModeIntentSessionMetadata(next, { v: 1, modeId: state.currentModeId, updatedAt: state.updatedAt });
}

export function createSessionRuntimeModesPublisher(params: Readonly<{
  agentId: string;
  source: AgentSessionModesSource;
  startupSignal?: AbortSignal;
  publishToDaemon?: (snapshot: AgentSessionModesSnapshot) => Promise<void>;
  session: Readonly<{
    getMetadataSnapshot(): Metadata | null;
    updateMetadataAsCurrentPublisher(updater: (current: Metadata) => Metadata, signal?: AbortSignal): Promise<void> | void;
  }>;
}>): Readonly<{ flush(): Promise<void>; stopAndDrain(): Promise<void>; dispose(): void }> {
  let lastDaemonObservation: string | undefined;
  let stopped = false;
  let pending = Promise.resolve();
  let startupSignal = params.startupSignal;
  let saveError: unknown = null;
  let subscription: ReturnType<AgentSessionModesSource['subscribe']> | null = null;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    void subscription?.dispose();
    subscription = null;
  };
  const publish = (snapshot: AgentSessionModesSnapshot): void => {
    if (stopped) return;
    pending = pending.then(async () => {
      if (stopped) return;
      if (params.publishToDaemon) {
        if (snapshot.modes === null && !snapshot.currentModeId) return;
        const observation = JSON.stringify(snapshot);
        if (lastDaemonObservation === observation) return;
        await params.publishToDaemon(snapshot);
        lastDaemonObservation = observation;
      } else {
        const metadata = params.session.getMetadataSnapshot();
        if (metadata
          ? applySessionRuntimeModes(metadata, params.agentId, snapshot) === metadata
          : !projectSessionRuntimeModes({ agentId: params.agentId, snapshot })) return;
        await params.session.updateMetadataAsCurrentPublisher(current =>
          applySessionRuntimeModes(current, params.agentId, snapshot), startupSignal);
      }
      saveError = null;
    }).catch((error: unknown) => {
      saveError = error;
      if (!classifyServerEndpointError(error).retryable) stop();
    });
  };
  publish(params.source.read());
  subscription = params.source.subscribe(publish);
  if (stopped) void subscription.dispose();
  const flush = async (): Promise<void> => {
    await pending;
    startupSignal = undefined;
    if (saveError !== null) throw saveError;
  };
  return Object.freeze({
    flush,
    async stopAndDrain() { stop(); await flush(); },
    dispose: stop,
  });
}
