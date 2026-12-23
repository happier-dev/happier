import { isDeepStrictEqual } from 'node:util';

import type { Metadata } from '@/api/types';
import { readSessionModesMetadata } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { SessionOwnerModeCatalogV2 } from '@happier-dev/protocol';
import type { AgentSessionModesSnapshot, AgentSessionModesSource } from '@happier-dev/plugin-sdk/agents/runtime';
import { applySessionControlsMetadata } from './publishSessionControlsMetadataBestEffort';

type SessionModesState = SessionOwnerModeCatalogV2;

/** Project observed inventory and accepted current facts; desired mode overrides are not evidence. */
export function projectSessionRuntimeModes(params: Readonly<{
  agentId: string;
  snapshot: AgentSessionModesSnapshot;
  previous?: SessionModesState | null;
}>): SessionModesState | null {
  const previous = params.previous?.agentId === params.agentId ? params.previous : null;
  if (params.snapshot.modes === null && !params.snapshot.currentModeId) return previous;
  const currentModeId = (params.snapshot.currentModeId || previous?.currentModeId) ?? null;
  const modes = params.snapshot.modes ?? previous?.availableModes;
  if (!modes) return null;
  if (previous?.currentModeId === currentModeId && isDeepStrictEqual(previous.availableModes, modes)) return previous;
  return {
    v: 2,
    agentId: params.agentId,
    updatedAt: params.snapshot.observedAt ?? previous?.updatedAt ?? 0,
    currentModeId,
    availableModes: [...modes],
  };
}

/** Apply native mode observations through the same metadata projection at startup and on push. */
export function applySessionRuntimeModes(metadata: Metadata, agentId: string, snapshot: AgentSessionModesSnapshot): Metadata {
  const state = projectSessionRuntimeModes({ agentId, snapshot, previous: readSessionModesMetadata(metadata) });
  return !state || JSON.stringify(state) === JSON.stringify(metadata.sessionModesV2)
    ? metadata : applySessionControlsMetadata(metadata, { sessionModesStateV2: state });
}

export function createSessionRuntimeModesPublisher(params: Readonly<{
  agentId: string;
  source: AgentSessionModesSource;
  publishToDaemon?: (snapshot: AgentSessionModesSnapshot) => Promise<void>;
  session: Readonly<{
    getMetadataSnapshot(): Metadata | null;
    updateMetadataAsCurrentPublisher(updater: (current: Metadata) => Metadata): Promise<void> | void;
  }>;
}>): Readonly<{ flush(): Promise<void>; stopAndDrain(): Promise<void>; dispose(): void }> {
  let lastDaemonObservation: string | undefined;
  let stopped = false;
  let pending = Promise.resolve();
  let terminalError: unknown = null;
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
      if (stopped || terminalError !== null) return;
      if (params.publishToDaemon) {
        if (snapshot.modes === null && !snapshot.currentModeId) return;
        const observation = JSON.stringify(snapshot);
        if (lastDaemonObservation === observation) return;
        await params.publishToDaemon(snapshot);
        lastDaemonObservation = observation;
        return;
      }
      const metadata = params.session.getMetadataSnapshot();
      if (metadata
        ? applySessionRuntimeModes(metadata, params.agentId, snapshot) === metadata
        : !projectSessionRuntimeModes({ agentId: params.agentId, snapshot })) return;
      await params.session.updateMetadataAsCurrentPublisher(current =>
        applySessionRuntimeModes(current, params.agentId, snapshot));
    }).catch((error: unknown) => {
      // The canonical metadata writer reports terminal transport failures by default.
      terminalError ??= error;
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'session_publisher_authority_lost') stop();
    });
  };
  publish(params.source.read());
  subscription = params.source.subscribe(publish);
  if (stopped) void subscription.dispose();
  const flush = async (): Promise<void> => {
    await pending;
    if (terminalError !== null) throw terminalError;
  };
  return Object.freeze({
    flush,
    async stopAndDrain() { stop(); await flush(); },
    dispose: stop,
  });
}
