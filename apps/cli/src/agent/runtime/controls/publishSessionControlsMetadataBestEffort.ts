import { isDeepStrictEqual } from 'node:util';
import type { Metadata } from '@/api/types';
import {
  projectSessionControlsMetadata,
  publishSessionControlsMetadataBestEffort as publishControls,
  type SessionControlMetadataProjection,
} from '@happier-dev/agent-session-host/sessionControlsMetadata';

type SessionControlMetadataSession = Readonly<{
  ensureMetadataSnapshot?: (opts: Readonly<{ timeoutMs: number }>) => Promise<unknown> | unknown;
  updateMetadata: (updater: (prev: Metadata) => Metadata) => Promise<void> | void;
}>;

export async function publishSessionControlsMetadataBestEffort(params: SessionControlMetadataProjection & Readonly<{
  session: SessionControlMetadataSession;
  metadataSnapshot?: Metadata | null;
  timeoutMs?: number;
}>): Promise<void> {
  const { session } = params;
  return publishControls({
    ...params,
    session: {
      ensureMetadataSnapshot: session.ensureMetadataSnapshot?.bind(session),
      updateMetadata: (patch) => session.updateMetadata(previous => applySessionControlsMetadataPatch(previous, patch)),
    },
  });
}

export function applySessionControlsMetadata(prev: Metadata, params: SessionControlMetadataProjection): Metadata {
  return applySessionControlsMetadataPatch(prev, projectSessionControlsMetadata(params));
}

function applySessionControlsMetadataPatch(prev: Metadata, patch: ReturnType<typeof projectSessionControlsMetadata>): Metadata {
  const previous = prev.sessionConfigOptionsV1;
  const observed = patch.sessionConfigOptionsV1;
  const configUnchanged = previous && observed && previous.agentId === observed.agentId
    && previous.modelConfigOptionId === observed.modelConfigOptionId
    && isDeepStrictEqual(previous.configOptions, observed.configOptions);
  return { ...prev, ...patch, ...(configUnchanged ? { sessionConfigOptionsV1: previous } : {}) };
}
