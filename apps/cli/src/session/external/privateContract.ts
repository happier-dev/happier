import type {
  Disposable,
  JsonValue,
  PluginDiagnosticData,
  PluginErrorData,
} from '@happier-dev/plugin-sdk';
import type {
  ExternalSessionAgentId,
  ExternalSessionRef,
  ExternalSessionSourceId,
  ExternalSessionsSource,
  ExternalSessionUserProjection,
  PluginAgentExternalSessionLinkData,
} from '@happier-dev/protocol';
import type {
  PluginOperationAvailability } from '@happier-dev/plugin-sdk';
import type {
  SessionsService,
} from '@happier-dev/plugin-sdk/sessions';
import type { ExternalSessionReadAfterDiagnostic } from '@happier-dev/plugin-sdk/sessions/external';

export type HostExternalSessionRef = ExternalSessionRef;

export type HostExternalSessionCandidate = Readonly<{
  ref: HostExternalSessionRef;
  title?: string;
  updatedAtMs?: number;
  capabilities: readonly ('attach' | 'transcript' | 'follow')[];
}>;

export type HostExternalTranscriptItem = Readonly<{
  id: string;
  /** Provider-fact identity for durable transcript idempotency; `id` remains the paging identity. */
  localId?: string;
  /** Explicit provider classification; the terminal projector enforces phase-specific handling. */
  userProjection?: ExternalSessionUserProjection;
  /**
   * Top-level Protocol sidechain/subagent identity
   * (`ExternalSessionTranscriptSourceItemV1Schema.sidechainId`). The terminal
   * projector carries it into the projected runtime event; a sidechain id
   * nested inside the provider's semantic body remains the fallback.
   */
  sidechainId?: string;
  timestampMs?: number;
  kind: 'user' | 'agent' | 'system' | 'event';
  toolResultMedia?: Readonly<{ sourceMessageId: string; toolCallId: string }>;
  data: JsonValue;
}>;

export type HostExternalTerminalSourceObservation = Readonly<{
  id: string;
  localId?: never;
  sidechainId?: never;
  timestampMs: number;
  kind: 'source_observation';
  data: JsonValue;
}>;

export type HostExternalTranscriptFollowEvent =
  | Readonly<{
      kind: 'data';
      phase?: 'initial_replay';
      providerSessionId?: string;
      source?: ExternalSessionsSource;
      items: readonly (HostExternalTranscriptItem | HostExternalTerminalSourceObservation)[];
      fromCursor: string | null;
      nextCursor: string;
    }>
  | Readonly<{
      kind: 'resyncRequired';
      reason: 'cursorDiscontinuity' | 'providerTruncated' | 'bufferOverflow';
      cursor: string | null;
    }>
  | Readonly<{
      kind: 'terminated';
      reason: 'disposed' | 'aborted' | 'retired' | 'providerFailure' | 'resyncRequired';
      cursor: string | null;
      code?: string;
    }>;

export type HostExternalTranscriptFollowResult =
  | Readonly<{
      status: 'following';
      startingCursor: string | null;
      subscription: Disposable;
      /**
       * Optional private lifecycle signal for follow owners whose work continues
       * after acquisition has returned. It resolves only for an unexpected
       * asynchronous failure; ordinary disposal and retirement leave it pending.
       */
      failure?: Promise<Error>;
    }>
  | Readonly<{
      status: 'unavailable';
      code: string;
      /** Host-private failure data, projected to status/code at public wire boundaries. */
      data?: PluginErrorData;
      /** False settles this admission evidence; unclassified failures remain retryable. */
      retryable?: boolean;
    }>;

export type HostExternalSessionFollowTarget = Readonly<{
  ref: HostExternalSessionRef;
  source: ExternalSessionsSource;
  linkData?: PluginAgentExternalSessionLinkData;
}>;

export type HostExternalSessionFollowTargetResolution =
  | Readonly<HostExternalSessionFollowTarget & {
      status: 'resolved';
    }>
  | Readonly<{
      status: 'unavailable';
      code: string;
      diagnostic?: HostExternalSessionFollowDiagnostic;
    }>;

/** Host-private, content-free explanation of a failed identity admission. */
export type HostExternalSessionFollowDiagnostic = Readonly<{
  reason: 'invalid_identity' | 'no_eligible_source' | 'retained_provider_ops_unavailable'
    | 'retained_source_validation_failed' | 'retained_source_identity_mismatch'
    | 'retained_source_not_matched' | 'source_capacity_exceeded' | 'source_retired'
    | 'provider_ops_unavailable' | 'source_validation_failed' | 'source_identity_mismatch'
    | 'provider_operation_failed' | 'candidate_not_found' | 'identity_ambiguous'
    | 'operation_failed' | 'source_materialization_failed';
  providerCode?: import('@happier-dev/plugin-sdk/sessions/external').AgentExternalSessionsFailureCode;
  sourceRegistryCode?: import('./configuredSourceRegistry').ConfiguredExternalSessionSourceRegistryError['code'];
  sourceMaterializationCode?: import('./configuredSourceMaterializer').ConfiguredExternalSessionSourceMaterializationError['code'];
  matchingSources?: number;
  currentSources?: number;
  followCapableSources?: number;
}>;

export type HostExternalTranscriptReadQuery =
  | Readonly<{
      mode?: 'page';
      cursor?: string;
      direction?: 'older' | 'newer';
      limit?: number;
      maxBytes?: number;
      signal?: AbortSignal;
    }>
  | Readonly<{
      mode: 'readAfter';
      cursor: string;
      limit?: number;
      maxBytes?: number;
      signal?: AbortSignal;
    }>;

export type HostExternalTranscriptReadResult =
  | Readonly<{
      mode: 'page';
      items: readonly HostExternalTranscriptItem[];
      nextCursor: string | null;
      tailCursor?: string | null;
      hasMore?: boolean;
      truncated?: boolean;
      diagnostics?: readonly ExternalSessionReadAfterDiagnostic[];
    }>
  | Readonly<{ mode: 'readAfter'; outcome: 'already_current' }>
  | Readonly<{
      mode: 'readAfter';
      outcome: 'advanced';
      items: readonly HostExternalTranscriptItem[];
      nextCursor: string;
      boundary: string;
      hasMore: boolean;
      diagnostics?: readonly ExternalSessionReadAfterDiagnostic[];
    }>
  | Readonly<{
      mode: 'readAfter';
      outcome:
        | 'gap_or_cursor_expired'
        | 'source_replaced'
        | 'source_unavailable';
    }>
  | Readonly<{
      mode: 'readAfter';
      outcome: 'read_failed';
      diagnostics?: readonly ExternalSessionReadAfterDiagnostic[];
    }>;

export interface PluginExternalSessionsDomainAuthorService {
  capabilities(): {
    list: PluginOperationAvailability;
    attach: PluginOperationAvailability;
    takeover: PluginOperationAvailability;
    transcript: PluginOperationAvailability;
    follow: PluginOperationAvailability;
  };
  list(query?: {
    agentId?: ExternalSessionAgentId;
    sourceId?: ExternalSessionSourceId;
    cursor?: string;
    limit?: number;
    maxBytes?: number;
    signal?: AbortSignal;
  }, options?: { signal?: AbortSignal }): Promise<{
    items: readonly HostExternalSessionCandidate[];
    nextCursor?: string | null;
    diagnostics?: readonly PluginDiagnosticData[];
  }>;
  closeList(cursor: string, options?: { signal?: AbortSignal }): Promise<void>;
  attach(
    ref: HostExternalSessionRef,
    options?: { signal?: AbortSignal },
  ): Promise<{ sessionId: string }>;
  readTranscript(
    ref: HostExternalSessionRef,
    query?: HostExternalTranscriptReadQuery,
  ): Promise<HostExternalTranscriptReadResult>;
  followTranscript(
    ref: HostExternalSessionRef,
    options: { cursor?: string; signal?: AbortSignal },
    listener: (event: HostExternalTranscriptFollowEvent) => void | Promise<void>,
  ): Promise<HostExternalTranscriptFollowResult>;
}

/** Current-global author projection, derived from the public SDK owner. */
export type HostExternalSessionsAuthorService = SessionsService['external'];
export function createExternalSessionsUnavailableCapabilities(
  code: string,
): Awaited<ReturnType<HostExternalSessionsAuthorService['capabilities']>> {
  const unavailable = Object.freeze({
    status: 'unavailable' as const,
    code,
  });
  return Object.freeze({
    list: unavailable,
    attach: unavailable,
    takeover: unavailable,
    transcript: unavailable,
    follow: unavailable,
  });
}
export type HostExternalSessionsAuthorTranscriptFollowEvent = Parameters<
  Parameters<HostExternalSessionsAuthorService['followTranscript']>[2]
>[0];

/** Exact-generation, source-bearing Runtime composition authority. */
export interface ExternalSessionsCompositionPort {
  /** Positive native identity lookup without granting terminal-follow capability. */
  resolveSourceIdentity(
    input: Parameters<ExternalSessionsCompositionPort['resolveFollowTarget']>[0]
      & Readonly<{ purpose?: 'accounting' | 'takeover' }>,
  ): Promise<HostExternalSessionFollowTargetResolution>;
  resolveFollowTarget(input: {
    agentId: ExternalSessionAgentId;
    remoteSessionId: ExternalSessionRef['remoteSessionId'];
    /**
     * Exact source this Session is already bound to, read by the host from the
     * Session's own link authority. When present the follow target resolves
     * through that source alone instead of scanning the Agent's configured
     * aggregate, so two configured sources exposing the same remote id cannot
     * make an already-bound Session ambiguous or silently rebind it to a source
     * it was never linked through. Callers outside the host's link authority
     * must not supply it.
     */
    boundSource?: ExternalSessionsSource;
    /** Private terminal admission ceiling; never projected through the public author service. */
    admissionDeadlineAtMs?: number;
    signal?: AbortSignal;
  }): Promise<HostExternalSessionFollowTargetResolution>;
  followTranscript(
    target: HostExternalSessionFollowTarget,
    options: {
      cursor?: string;
      /** Private terminal bootstrap fact; never projected through the public author service. */
      initialReplay?: boolean;
      projection?: 'terminal';
      replay?: 'fresh';
      /** One absolute deadline shared by the complete replay-to-live admission sequence. */
      admissionDeadlineAtMs?: number;
      signal?: AbortSignal;
    },
    listener: (event: HostExternalTranscriptFollowEvent) => void | Promise<void>,
  ): Promise<HostExternalTranscriptFollowResult>;
}

export type PluginExternalSessionsDomainComposition = Readonly<{
  authorService: PluginExternalSessionsDomainAuthorService;
  compositionPort: ExternalSessionsCompositionPort;
}>;
