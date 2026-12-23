import type {
  ExternalSessionCandidateV1,
  ExternalSessionsSource,
  ExternalSessionTranscriptRawMessageV1,
  PluginAgentExternalLinkedTakeoverWriterSafetyV1,
  PluginAgentExternalSessionLinkData,
  RuntimeDescriptorV1,
} from '@happier-dev/protocol';
import type {
  SessionStateUpdateV1,
  TranscriptSourcePage,
} from '@happier-dev/agents';
import type {
  AgentExternalSessionNativeImportSource,
  AgentExternalSessionCandidateIndexLookup,
  AgentExternalSessionTerminalObservation,
  AgentExternalSessionCandidateIndexState,
  AgentExternalSessionsTranscriptPage,
  AgentExternalSessionCandidate,
  AgentLocalHistoryContribution,
} from '@happier-dev/plugin-sdk/sessions/external';

export type IndexedExternalSessionCandidate = ExternalSessionCandidateV1 & Readonly<{
  /** Private Agent checkpoint consumed and persisted only by candidateQuery. */
  candidateIndexState?: AgentExternalSessionCandidateIndexState;
  logFacts?: AgentExternalSessionCandidate['logFacts'];
  resolvedSource?: AgentExternalSessionCandidate['resolvedSource'];
}>;

type LocalHistoryRequest<T> = Omit<T, 'source' | 'signal' | 'managedEndpointRead' | 'managedEndpointDelete' | 'exec' | 'ripgrep' | 'logger' | 'readAccountSettings'> &
  Readonly<{ source: ExternalSessionsSource; signal?: AbortSignal }>;
type LocalHistoryOperation<T> = NonNullable<T> extends (request: infer Request) => infer Result
  ? (request: LocalHistoryRequest<Request>) => Promise<Extract<Awaited<Result>, { ok: true; value: unknown }>['value']>
  : never;

export type ExternalSessionLocalHistoryOperations = Readonly<{
  storage: AgentLocalHistoryContribution['storage'];
  describeLogs: LocalHistoryOperation<AgentLocalHistoryContribution['describeLogs']>;
  resolveRoots?: LocalHistoryOperation<AgentLocalHistoryContribution['resolveRoots']>;
  findCandidates?: LocalHistoryOperation<AgentLocalHistoryContribution['findCandidates']>;
  retention?: {
    read: LocalHistoryOperation<NonNullable<AgentLocalHistoryContribution['retention']>['read']>;
    write: LocalHistoryOperation<NonNullable<AgentLocalHistoryContribution['retention']>['write']>;
  };
  keep?: LocalHistoryOperation<AgentLocalHistoryContribution['keep']>;
  remove?: LocalHistoryOperation<AgentLocalHistoryContribution['remove']>;
}>;

export type ExternalSessionCandidatesPage = Readonly<{
  candidates: readonly IndexedExternalSessionCandidate[];
  nextCursor: string | null;
  searchIncomplete?: boolean;
  contentCoverage?: 'complete' | 'partial' | 'unsupported';
}>;

export type ExternalSessionTranscriptPage = TranscriptSourcePage<ExternalSessionTranscriptRawMessageV1 | AgentExternalSessionTerminalObservation>
  & Pick<AgentExternalSessionsTranscriptPage, 'diagnostics'>;

export type ExternalSessionTranscriptReadAfter =
  | Readonly<{ outcome: 'already_current' }>
  | (Readonly<{
    outcome: 'advanced';
    items: readonly (ExternalSessionTranscriptRawMessageV1 | AgentExternalSessionTerminalObservation)[];
    nextCursor: string;
    boundary: string;
    hasMore: boolean;
  }> & Pick<AgentExternalSessionsTranscriptPage, 'diagnostics'>)
  | Readonly<{ outcome: 'gap_or_cursor_expired' }>
  | Readonly<{ outcome: 'source_replaced' }>
  | Readonly<{ outcome: 'source_unavailable' }>
  | (Readonly<{ outcome: 'read_failed' }> & Pick<AgentExternalSessionsTranscriptPage, 'diagnostics'>);

export type ExternalSessionLinkIdentity = Readonly<{
  remoteSessionId: string;
  source: ExternalSessionsSource;
  /** Source-owned transient media evidence; never persisted in link metadata. */
  transcriptMediaReadRoots?: readonly string[];
  runtimeDescriptor?: RuntimeDescriptorV1 | null;
  vendorMetadata?: Record<string, unknown>;
  externalSessionMetadata?: Record<string, unknown>;
  sessionStateUpdates?: readonly SessionStateUpdateV1[];
}>;

export type ExternalSessionSourceValidationResult =
  | Readonly<{
    ok: true;
    source: ExternalSessionsSource;
    /** Source-owned transient media evidence; absent evidence grants no roots. */
    transcriptMediaReadRoots?: readonly string[];
  }>
  | Readonly<{ ok: false; error: string }>;

export type ExternalSessionProviderOps = Readonly<{
  localHistory?: ExternalSessionLocalHistoryOperations;
  /** Positive source-declaration evidence; missing is unsupported. */
  contentSearch?: boolean;
  /**
   * Static Agent-leaf evidence for continuing single-writer safety after an
   * external-linked takeover. Absence always degrades to unsupported.
   */
  externalLinkedTakeoverWriterSafety?: PluginAgentExternalLinkedTakeoverWriterSafetyV1;
  /**
   * Whether the Agent's current runtime generation admitted an External
   * Session takeover contribution (`externalSessionTakeover`). Both takeover
   * storage modes resolve their post-admission launch through that exact
   * generation's contribution, so a generation without one must never
   * advertise takeover. Absence always degrades to not admitted.
   */
  externalSessionTakeoverAdmitted?: true;
  validateSource: (params: Readonly<{
    source: ExternalSessionsSource;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
  }>) => Promise<ExternalSessionSourceValidationResult> | ExternalSessionSourceValidationResult;
  listCandidates: (params: Readonly<{
    source: ExternalSessionsSource;
    cursor?: string;
    limit: number;
    searchTerm?: string;
    searchMode?: 'fast' | 'full';
    searchTarget?: 'metadata' | 'content';
    includeThreads?: boolean;
    includeTitles?: boolean;
    logFacts?: true;
    maxBytes?: number;
    signal?: AbortSignal;
    /** Containing caller's hard invocation deadline. */
    deadlineAtMs?: number;
    /** Cooperative content-scan deadline; terminal page settlement may follow it. */
    scanDeadlineAtMs?: number;
    readCandidateIndexState?: AgentExternalSessionCandidateIndexLookup;
  }>) => Promise<ExternalSessionCandidatesPage>;
  /** Optional display enrichment of the selected page, never discovery or identity. */
  hydrateCandidates?: (params: Readonly<{
    source: ExternalSessionsSource;
    candidates: readonly IndexedExternalSessionCandidate[];
    maxBytes?: number;
    signal?: AbortSignal;
    deadlineAtMs?: number;
  }>) => Promise<readonly IndexedExternalSessionCandidate[]>;
  materializeTranscriptMedia?: (params: Readonly<{
    source: ExternalSessionsSource;
    remoteSessionId: string;
    itemId: string;
    sourceMessageId: string;
    toolCallId: string;
    cursor: string;
    signal?: AbortSignal;
    deadlineAtMs?: number;
  }>) => Promise<void>;
  pageTranscript: (params: Readonly<{
    projection?: 'terminal';
    source: ExternalSessionsSource;
    remoteSessionId: string;
    sourceItemId?: string;
    direction: 'older' | 'newer';
    cursor?: string;
    maxBytes: number;
    maxItems: number;
    /**
     * Optional caller-owned absolute ceiling for a larger admission that spans
     * several provider calls. The generation wrapper preserves this deadline.
     */
    deadlineAtMs?: number;
    allowProviderFallback?: boolean;
    signal?: AbortSignal;
  }>) => Promise<ExternalSessionTranscriptPage>;
  readAfterTranscript: (params: Readonly<{
    projection?: 'terminal';
    source: ExternalSessionsSource;
    remoteSessionId: string;
    cursor: string;
    maxBytes: number;
    maxItems: number;
    deadlineAtMs?: number;
    allowProviderFallback?: boolean;
    signal?: AbortSignal;
  }>) => Promise<ExternalSessionTranscriptReadAfter>;
  canonicalizeLinkedSession?: (params: Readonly<{
    metadata: Record<string, unknown>;
    remoteSessionId: string;
    source: ExternalSessionsSource;
    signal?: AbortSignal;
  }>) => Promise<Readonly<{
    remoteSessionId: string;
    source: ExternalSessionsSource;
    transcriptMediaReadRoots?: readonly string[];
  }>>;
  resolveLinkIdentity?: (params: Readonly<{
    remoteSessionId: string;
    source: ExternalSessionsSource;
    runtimeDescriptor?: RuntimeDescriptorV1 | null;
    metadata?: Record<string, unknown>;
    signal?: AbortSignal;
  }>) => Promise<ExternalSessionLinkIdentity>;
}>;

export class ExternalSessionProviderFailureError extends Error {
  readonly code: string;
  readonly operation: string;
  readonly retryable: boolean;

  constructor(params: Readonly<{
    code: string;
    message: string;
    operation: string;
    retryable?: boolean;
    cause?: unknown;
  }>) {
    super(params.message, params.cause === undefined ? undefined : { cause: params.cause });
    this.name = 'ExternalSessionProviderFailureError';
    this.code = params.code;
    this.operation = params.operation;
    this.retryable = params.retryable === true;
  }
}

export function isExternalSessionProviderFailureError(error: unknown): error is ExternalSessionProviderFailureError {
  return error instanceof ExternalSessionProviderFailureError;
}

export function readExternalSessionJsonlRecordLimit(error: unknown): Readonly<{
  code: 'JSONL_RECORD_TOO_LARGE';
  message: string;
}> | null {
  if (!isExternalSessionProviderFailureError(error) || error.code !== 'JSONL_RECORD_TOO_LARGE') return null;
  // Only the scanner's numeric boundary may cross the host's public error surfaces.
  const boundary = / at (backward|forward) offset (\d{1,16})\./u.exec(error.message);
  return {
    code: error.code,
    message: boundary
      ? `JSONL record exceeds the read limit at ${boundary[1]} offset ${boundary[2]}.`
      : 'JSONL record exceeds the read limit.',
  };
}

export type ExternalSessionExecutionSurface = Readonly<Partial<ExternalSessionProviderOps> & {
  resolveNativeImportSource?(request: Readonly<{
    source: ExternalSessionsSource;
    remoteSessionId: string;
    linkData?: PluginAgentExternalSessionLinkData;
    signal?: AbortSignal;
    deadlineAtMs?: number;
  }>): Promise<AgentExternalSessionNativeImportSource>;
}>;

/** Provider callbacks required by the canonical transcript-follow corridor. */
export type ExternalSessionFollowProviderOps = Required<Pick<
  ExternalSessionProviderOps,
  | 'validateSource'
  | 'resolveLinkIdentity'
  | 'pageTranscript'
  | 'readAfterTranscript'
>>;
