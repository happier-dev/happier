import type { TranscriptSessionPort } from '@/api/session/transcriptPort';
import type { Metadata } from '@/api/types';
import type { SessionTranscriptObservationProvenanceV1, ToolNormalizationSourceV3 } from '@happier-dev/protocol';

/**
 * Minimal session client surface required by ACP runtimes + replay importers.
 *
 * This is intentionally a stable seam: ACP code should depend on this small interface
 * instead of the full `ApiSessionClient` concrete class to keep tests and adapters
 * lightweight and deterministic.
 */
export type AcpReplaySidechainSessionClient = Readonly<{
  enqueueAgentMessageCommitted: NonNullable<TranscriptSessionPort['enqueueAgentMessageCommitted']>;
  sendAgentSessionMediaCommitted?: TranscriptSessionPort['sendAgentSessionMediaCommitted'];
}>;

export type AcpReplayHistorySessionClient = AcpReplaySidechainSessionClient & Readonly<{
  enqueueUserTextMessageCommitted: (
    text: string,
    opts: { localId: string; meta?: Record<string, unknown>; provenance: SessionTranscriptObservationProvenanceV1 },
  ) => Promise<Readonly<{ persisted: boolean; delivered: boolean }>>;
  updateMetadata: (handler: (metadata: Metadata) => Metadata) => Promise<void> | void;
  getMetadataSnapshot?: () => Metadata | null;
  fetchRecentTranscriptTextItemsForAcpImport: (
    opts?: { take?: number },
  ) => Promise<Array<{ role: 'user' | 'agent'; text: string }>>;
}>;

export type AcpRuntimeSessionClient = AcpReplayHistorySessionClient & Readonly<{
  sessionId?: string;
  keepAlive: (thinking: boolean, mode: 'local' | 'remote') => void;
  sendAgentMessageEphemeral?: TranscriptSessionPort['sendAgentMessageEphemeral'];
  sendAgentMessageEphemeralDelta?: TranscriptSessionPort['sendAgentMessageEphemeralDelta'];
  getEphemeralStreamConnectionEpoch?: TranscriptSessionPort['getEphemeralStreamConnectionEpoch'];
}>;

/** Binds the admitted runtime source to replay writes before history is imported. */
export function bindAcpReplaySessionToolSource(params: Readonly<{
  session: AcpReplayHistorySessionClient;
  source: ToolNormalizationSourceV3;
}>): AcpReplayHistorySessionClient {
  const { session, source } = params;
  return {
    enqueueAgentMessageCommitted: (provider, body, opts) => session.enqueueAgentMessageCommitted(
      provider, body, { ...opts, toolNormalizationSource: source },
    ),
    enqueueUserTextMessageCommitted: (text, opts) => session.enqueueUserTextMessageCommitted(text, opts),
    updateMetadata: (handler) => session.updateMetadata(handler),
    getMetadataSnapshot: () => session.getMetadataSnapshot?.() ?? null,
    fetchRecentTranscriptTextItemsForAcpImport: (opts) => session.fetchRecentTranscriptTextItemsForAcpImport(opts),
    ...(session.sendAgentSessionMediaCommitted
      ? { sendAgentSessionMediaCommitted: session.sendAgentSessionMediaCommitted.bind(session) }
      : {}),
  };
}
