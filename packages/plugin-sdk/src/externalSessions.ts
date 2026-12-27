/** @moduleRealm daemon */
import type {
    AgentExternalSessionNativeImport,
    AgentExternalSessionNativeImportSource,
    AgentExternalSessionNativeImportSourceRequest,
} from './externalSessionNativeImport.js';
import { AgentExternalSessionTranscriptRawRecordSchema as canonicalAgentExternalSessionTranscriptRawRecordSchema } from '@happier-dev/protocol/sessions/messages/agentExternalSessionTranscriptRawRecord';
import { HAPPIER_BASE_SYSTEM_PROMPT_ATTACHMENTS_V1 as canonicalHappierBaseSystemPromptAttachmentsV1, HAPPIER_BASE_SYSTEM_PROMPT_LINKED_WORKSPACE_FILES_V1 as canonicalHappierBaseSystemPromptLinkedWorkspaceFilesV1, HAPPIER_BASE_SYSTEM_PROMPT_OPTIONS_V1 as canonicalHappierBaseSystemPromptOptionsV1, HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1 as canonicalHappierBaseSystemPromptSessionTitleInitialV1 } from '@happier-dev/protocol/prompts/systemPromptBaseV1';
import {
    isAgentExternalSessionsFailureCode,
    type AgentExternalSessionsFailureCode,
} from './sessions/external/failureCodes.js';

export const HAPPIER_BASE_SYSTEM_PROMPT_ATTACHMENTS_V1: string =
    canonicalHappierBaseSystemPromptAttachmentsV1;
export const HAPPIER_BASE_SYSTEM_PROMPT_LINKED_WORKSPACE_FILES_V1: string =
    canonicalHappierBaseSystemPromptLinkedWorkspaceFilesV1;
export const HAPPIER_BASE_SYSTEM_PROMPT_OPTIONS_V1: string =
    canonicalHappierBaseSystemPromptOptionsV1;
export const HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1: string =
    canonicalHappierBaseSystemPromptSessionTitleInitialV1;

import type { ManagedServiceResponse, ManagedServiceSpec } from './managed-services/contract.js';
import type { RequestAuthFactsV1 } from './connectedAccounts.js';
import type { ExecService } from './exec.js';
import type { LoggerService } from './services/core.js';
import type { JsonValue } from './identity.js';
import type { SessionMediaService, SessionMessageRole, SessionSchema } from './services/sessions.js';
import type { AgentAcpRuntimeOptions } from './agentRuntime/acp.js';
import type { UsageObservationCost, UsageObservationScope, UsageObservationTokens } from './usage.js';
import type { AgentExternalSessionObservationReconcileResourceRequest, AgentExternalSessionObservationResourceDescriptorV1, AgentExternalSessionObservationWatchFileChangesV1 } from './externalSessionObservation.js';

/**
 * Public author shape for one admitted External Session transcript record.
 * Protocol remains the runtime validator; the SDK owns its structural author
 * declaration so external plugins do not acquire a private Protocol type edge.
 */
export type AgentExternalSessionTranscriptRawRecord =
    | Readonly<{
        role: 'user';
        content: Readonly<{ type: 'text'; text: string }>;
        /** Transient standard ACP image blocks consumed by Session media import, never persisted inline. */
        media?: readonly { type: 'image'; mimeType: string; data: string }[];
    }>
    | Readonly<{
        role: 'agent';
        content: JsonValue;
        /** Transient standard ACP image blocks consumed by Session media import, never persisted inline. */
        media?: readonly { type: 'image'; mimeType: string; data: string }[];
    }>;

/** Portable JSON fact retained by one External Session source link. */
export type AgentExternalSessionLinkDataValue =
    | null
    | boolean
    | number
    | string
    | readonly AgentExternalSessionLinkDataValue[]
    | Readonly<{ readonly [key: string]: AgentExternalSessionLinkDataValue }>;

/** Opaque source-link data accepted and normalized by the canonical Protocol parser. */
export type AgentExternalSessionLinkData = Readonly<{
    readonly [key: string]: AgentExternalSessionLinkDataValue;
}>;

/**
 * Opaque Agent-owned enrichment checkpoint persisted only by the host's
 * canonical candidate index. It is never link identity or recipient output.
 */
export type AgentExternalSessionCandidateIndexState = AgentExternalSessionLinkData;

export type AgentExternalSessionCandidateIndexLookup = (
    candidate: Readonly<{
        remoteSessionId: string;
        linkData?: AgentExternalSessionLinkData;
    }>,
) => AgentExternalSessionCandidateIndexState | undefined;

/** Source provenance admitted only for eligible user transcript rows. */
export type AgentExternalSessionUserProjection =
    | 'source_fact'
    | 'terminal_origin'
    | 'host_prompt_echo';

/** The Protocol parser remains the sole runtime admission owner. */
export const AgentExternalSessionTranscriptRawRecordSchema: SessionSchema<
    AgentExternalSessionTranscriptRawRecord
> = canonicalAgentExternalSessionTranscriptRawRecordSchema;

export { isAgentExternalSessionsFailureCode };
export type {
    AgentExternalSessionNativeImport,
    AgentExternalSessionNativeImportRequest,
    AgentExternalSessionNativeImportResult,
    AgentExternalSessionNativeImportSource,
    AgentExternalSessionNativeImportSourceRequest,
} from './externalSessionNativeImport.js';
export type { AgentExternalSessionsFailureCode };

export type AgentExternalSessionsResult<T> =
    | Readonly<{ ok: true; value: T }>
    | Readonly<{
        ok: false;
        code: AgentExternalSessionsFailureCode;
        message?: string;
        retryable?: boolean;
    }>;

export type AgentExternalSessionSource = Readonly<{
    kind: string;
} & Record<string, AgentExternalSessionLinkDataValue>>;

export type AgentExternalSessionsManagedEndpointReadRequest = Readonly<{
    pathAndQuery: string;
    headers?: Readonly<Record<string, string>>;
}>;

export type AgentExternalSessionsManagedEndpointReadResponse = Readonly<{
    ok: boolean;
    status: number;
    statusText: string;
    headers: Readonly<Record<string, string>>;
    body: ManagedServiceResponse['body'];
}>;

export type AgentExternalSessionsManagedEndpointRead = {
    (request: AgentExternalSessionsManagedEndpointReadRequest): Promise<AgentExternalSessionsManagedEndpointReadResponse>;
    /**
     * Available for a selected Connected Account HTTP purpose. Resolve a relative GET path
     * from the same materialization that supplies the host-held credential headers.
     */
    readonly fromConnectedAccount?: (request: Readonly<{
        pathAndQuery(facts: Readonly<RequestAuthFactsV1>): string;
        headers?: AgentExternalSessionsManagedEndpointReadRequest['headers'];
    }>) => Promise<AgentExternalSessionsManagedEndpointReadResponse>;
};

/** Host-owned DELETE against the source endpoint, stamped only on an admitted database history removal. */
export type AgentLocalHistoryManagedEndpointDelete = (
    request: Readonly<{ pathAndQuery: string }>,
) => Promise<AgentExternalSessionsManagedEndpointReadResponse>;

/** Default page budget shared by the host transcript policy and SDK JSONL accounting. */
export const DEFAULT_EXTERNAL_SESSIONS_PAGE_BYTES = 524_288;

/**
 * Caller-owned cancellation and optional operation budgets. Omission does not
 * establish an implicit deadline or serialized-result limit.
 */
export type AgentExternalSessionsInvocationBounds = Readonly<{
    signal: AbortSignal;
    deadlineAtMs?: number;
    maxSerializedBytes?: number;
}>;

/** Packaged host tool; paths are the source-owned file set, never PATH resolution. */
export type AgentExternalSessionsRipgrep = Readonly<{
    run(request: Readonly<{
        args: readonly string[];
        paths: readonly string[];
        signal?: AbortSignal;
    }>): Promise<Readonly<{
        exitCode: number;
        stdout: string;
        stderr: string;
        stdoutTruncated?: boolean;
        stderrTruncated?: boolean;
    }>>;
}>;

export type AgentExternalSessionsInvocation =
    AgentExternalSessionsInvocationBounds & Readonly<{
        /** The owning Machine admitted the exact source from retained owner metadata. */
        recordedNativeSource?: true;
        /** Optional host file logger; diagnostics must exclude transcript text. */
        logger?: Pick<LoggerService, 'debug'>;
        /**
         * Host-stamped for every generation-bound auxiliary call. Isolated
         * harnesses must supply a fail-closed callback when no endpoint exists.
         */
        managedEndpointRead: AgentExternalSessionsManagedEndpointRead;
        /**
         * Host-stamped execution authority for this generation-bound call.
         * It uses the same manifest-declared process/tool grants and lifecycle
         * fencing as every other Agent invocation.
         */
        exec: ExecService;
        ripgrep: AgentExternalSessionsRipgrep;
    }>;

/**
 * The canonical terminal classification for one bounded External Sessions
 * contribution call. It intentionally establishes only host-owned invocation
 * facts; source-specific failures remain owned by each Agent contribution.
 */
export function getAgentExternalSessionsInvocationFailure(
    invocation: AgentExternalSessionsInvocationBounds,
): Extract<AgentExternalSessionsResult<never>, { ok: false }> | null {
    if (invocation.signal.aborted) {
        // The receiving RPC owns this reason. A deadline-triggered abort must
        // retain its timeout meaning; an explicit Stop remains cancellation.
        const reason: unknown = invocation.signal.reason;
        if (reason !== null && typeof reason === 'object'
            && 'code' in reason && reason.code === 'RPC_REQUEST_TIMEOUT') {
            return {
                ok: false,
                code: 'timeout',
                message: 'External-session operation exceeded its deadline.',
                retryable: true,
            };
        }
        return {
            ok: false,
            code: 'cancelled',
            message: 'External-session operation was cancelled.',
        };
    }
    if (invocation.deadlineAtMs !== undefined && Date.now() >= invocation.deadlineAtMs) {
        return {
            ok: false,
            code: 'timeout',
            message: 'External-session operation exceeded its deadline.',
            retryable: true,
        };
    }
    if (invocation.maxSerializedBytes !== undefined && (!Number.isFinite(invocation.maxSerializedBytes) || invocation.maxSerializedBytes < 1)) {
        return {
            ok: false,
            code: 'invalid_request',
            message: 'External-session result byte bound must be positive.',
        };
    }
    return null;
}

/**
 * Measures the complete contribution result, including its success/failure
 * envelope, with the same UTF-8 JSON contract the host enforces.
 */
export function isAgentExternalSessionsResultWithinByteBudget(
    result: AgentExternalSessionsResult<unknown>,
    maxSerializedBytes: number | undefined,
): boolean {
    return maxSerializedBytes === undefined || Buffer.byteLength(JSON.stringify(result), 'utf8') <= maxSerializedBytes;
}

/**
 * A valid host result bound that cannot fit an Agent-produced value is an
 * Agent fault, never a malformed caller request. It is nonretryable because
 * repeating the same contribution output cannot make it fit.
 */
export function createAgentExternalSessionsProducerOverflowFailure(
    message: string,
): AgentExternalSessionsResult<never> {
    return {
        ok: false,
        code: 'agent_error',
        message,
        retryable: false,
    };
}

/**
 * Marks a candidate as one of the Agent's internal threads rather than a
 * session a person started. Absent means top-level.
 */
export type AgentExternalSessionCandidateThread = Readonly<{
    kind: 'reviewer' | 'subagent';
    parentRemoteSessionId: string | null;
    parentTitle?: string;
}>;

export type AgentExternalSessionCandidate = Readonly<{
    remoteSessionId: string;
    title?: string;
    /** Display facts observed by the existing native read, never link identity. */
    cwd?: string;
    /** Complete decoded transcript count; omitted when coverage is partial. */
    messageCount?: number;
    updatedAtMs: number;
    createdAtMs?: number;
    archived?: boolean;
    thread?: AgentExternalSessionCandidateThread;
    linkData?: AgentExternalSessionLinkData;
    /** Private candidate-specific source refinement within the admitted source. */
    resolvedSource?: AgentExternalSessionSource;
    /** Private machine-local facts requested only by the Local History inventory. */
    logFacts?: Readonly<{
        sizeBytes: number | null;
        primaryPath?: string;
        /** Lexical lookup hints; describeLogs remains the authority on owned paths. */
        relatedPaths?: readonly string[];
        /** A paged metadata walk may discover segments for one session on several pages. */
        segments?: readonly Readonly<{ path: string; sizeBytes: number }>[];
    }>;
    /** Decoded visible-text hit; ordinal is presentation, never a Happier seq. */
    match?: Readonly<{ snippet: string; sourceItemId: string; messageIndex: number }>;
    /** Private resumable enrichment state; the host strips it before publication. */
    candidateIndexState?: AgentExternalSessionCandidateIndexState;
}>;

/**
 * Host-derived origin classification for a user transcript row eligible for
 * terminal follow. It is producer-to-host metadata, never an assertion from a
 * recipient-facing transcript reader or a substitute for raw-envelope role.
 */
/**
 * One transcript item produced by an Agent contribution. `raw` carries the
 * canonical transcript record; source-derived role and identity metadata stay
 * beside it rather than inside it, so `raw` never has to be loosened to carry
 * routing facts.
 *
 * This is the Agent-direction producer facet. The consumer facet an ordinary
 * plugin receives from `SessionsService.external.readTranscript` is
 * `ExternalSessionTranscriptItem`, whose recipient-safe projection of this
 * record is named `data`, not `raw`.
 */
export type AgentExternalSessionTranscriptItem = Readonly<{
    id: string;
    /** Source creation time, when known; a revision timestamp is not a creation time. */
    createdAtMs?: number;
    localId?: string | null;
    sidechainId?: string | null;
    messageRole?: SessionMessageRole | null;
    userProjection?: AgentExternalSessionUserProjection;
    toolResultMedia?: Readonly<{ sourceMessageId: string; toolCallId: string }>;
    raw: AgentExternalSessionTranscriptRawRecord;
}>;

/** Nonvisual native evidence admitted only by terminal source following. */
export type AgentExternalSessionTerminalObservation = Readonly<{
    id: string;
    /** Nonvisual evidence cannot claim transcript/user-message classification. */
    localId?: never;
    sidechainId?: never;
    messageRole?: never;
    userProjection?: never;
    createdAtMs: number;
    raw: Readonly<{ role: 'source_observation'; content: JsonValue }>;
}>;

export type AgentExternalSessionsResolveSourceRequest = AgentExternalSessionsInvocation & Readonly<{
    source: AgentExternalSessionSource;
    /** Source admission alone needs no accounting inventory. Omission retains
     * accounting discovery; older contributions may safely ignore false. */
    includeAccountingSource?: boolean;
    /** Machine Storage admission requests a metadata-only local source. */
    localHistory?: true;
}>;
export type AgentExternalSessionsResolveSourceResult = Readonly<{
    source: AgentExternalSessionSource;
    /** Metadata-only source-wide accounting discovery; never grants capture consent. */
    accountingSource?: AgentExternalSessionAccountingSource;
    /**
     * Transient, source-owned absolute directories for media paths emitted by
     * this source. The host validates this evidence at admission and must not
     * copy it into persisted link data or transcript records.
     */
    transcriptMediaReadRoots?: readonly string[];
}>;

export type AgentExternalSessionAccountingSource = Readonly<{
    /** Exact source ids emitted by this source's accounting codecs, discovered without reading records. */
    accountingSources?: readonly string[];
    /** Files already enumerated without opening records; omit when no inventory was observed. */
    discoveredFileCount?: number;
    rootPath?: string;
    rootField?: string;
    resourceKey: string;
    changeObservation: AgentExternalSessionObservationResourceDescriptorV1['changeObservation'];
    /**
     * Required with `watch_file_changes`. With `observe_resource` it names the files the Agent's other
     * processes write too, so conversations its server does not report are found as well.
     */
    watchFileChanges?: AgentExternalSessionObservationWatchFileChangesV1;
}>;

export type AgentExternalSessionAccountingObservation = Readonly<{
    nativeSessionId: string;
    observedAt: number;
    inferenceId?: string;
    parentNativeSessionId?: string;
    /** Additional source identity fields identifying this native Session within the admitted source. Machine-local. */
    sessionSourceFields?: AgentExternalSessionLinkData;
    /** Exact native cwd/project evidence; machine-local and never an ingest field. */
    project?: Readonly<{ rootPath: string; label?: string }>;
    /** Native counter semantics; omission leaves inclusivity unknown. */
    accounting?: Readonly<{
        inputIncludesCache?: boolean;
        outputIncludesReasoning?: boolean;
        /** The part of `cacheWrite` kept for an hour, which costs more than a five-minute write. */
        longCacheWriteTokens?: number;
    }>;
    observation: Readonly<{
        provider: string;
        source: string;
        scope: UsageObservationScope;
        key: string | null;
        modelId: string | null;
        tokens: UsageObservationTokens | null;
        cost: UsageObservationCost | null;
        contextUsedTokens: number | null;
        contextWindowTokens: number | null;
    }>;
}>;

/**
 * An explicit maxSerializedBytes bounds the complete serialized result. When
 * omitted, the SDK JSONL reader pages the serialized observations separately
 * from the opaque cursor. A record larger than that default advances alone.
 */
export type AgentExternalSessionsReadAccountingRequest = AgentExternalSessionsInvocation & Readonly<{
    source: AgentExternalSessionSource;
    /** Opaque source-owned cursor; omission requests initial capture. */
    cursor?: string;
    /** Complete observed Session invalidations since this cursor. Omission means
     * coarse reconciliation; an empty list means no observed change. Readers
     * may safely ignore this optimization and reconcile the whole source. */
    changedNativeSessionIds?: readonly string[];
    /** Exact changed inferences for Sessions listed in changedNativeSessionIds.
     * A listed Session without an entry still needs Session-wide reconciliation. */
    changedNativeInferences?: readonly Readonly<{ nativeSessionId: string; inferenceId: string }>[];
    /** Optional process-local watch facts since the cursor. File readers may
     * admit new names under the same source roots as a full reconciliation. */
    changedFiles?: readonly string[];
}>;

export type AgentExternalSessionsReadAccountingResult =
    | Readonly<{ outcome: 'unchanged' }>
    | Readonly<{
        outcome: 'advanced';
        observations: readonly AgentExternalSessionAccountingObservation[];
        nextCursor: string;
        coverage: Readonly<{ complete: boolean; reason?: string }>;
    }>
    | Readonly<{ outcome: 'source_replaced' }>
    | Readonly<{ outcome: 'gap_or_cursor_expired' }>
    | Readonly<{ outcome: 'source_unavailable' }>
    | Readonly<{ outcome: 'read_failed' }>;

export type AgentExternalSessionsListCandidatesRequest = AgentExternalSessionsInvocation & Readonly<{
    maxSerializedBytes: number;
    source: AgentExternalSessionSource;
    cursor?: string;
    maxItems: number;
    searchTerm?: string;
    searchMode?: 'fast' | 'full';
    searchTarget?: 'metadata' | 'content';
    /** Optional inventory optimization: skip sources last updated before this
     * inclusive timestamp. Callers retain their own eligibility filter because
     * older readers may ignore it. Does not authorize a path or change identity. */
    updatedAfterMs?: number;
    /** Omit optional title enrichment for unsearched inventories. Identity and
     * thread classification remain unchanged; omitted defaults to enrichment. */
    includeTitles?: boolean;
    /** Enumerate native history from metadata only, without opening transcripts. */
    logFacts?: true;
    /** Cooperative content-scan deadline; a partial page may finalize afterward.
     * Cancellation and the inherited deadlineAtMs still own invocation lifetime. */
    scanDeadlineAtMs?: number;
    /**
     * List the Agent's internal threads too. Absent or false: top-level
     * sessions only, and pages, cursors and progress describe that listing.
     */
    includeThreads?: boolean;
    /** Read-only lookup into the host's per-row checkpoints for rows it has served. */
    readCandidateIndexState?: AgentExternalSessionCandidateIndexLookup;
}>;
export type AgentExternalSessionsListCandidatesResult = Readonly<{
    candidates: readonly AgentExternalSessionCandidate[];
    nextCursor: string | null;
    searchIncomplete?: boolean;
    contentCoverage?: 'complete' | 'partial' | 'unsupported';
}>;

/** Optional display enrichment for an already selected, source-admitted page.
 * Preserve count, order, identity and every fact except title/cwd/messageCount.
 */
export type AgentExternalSessionsHydrateCandidatesRequest = AgentExternalSessionsInvocation & Readonly<{
    maxSerializedBytes: number;
    source: AgentExternalSessionSource;
    candidates: readonly AgentExternalSessionCandidate[];
}>;
export type AgentExternalSessionsHydrateCandidatesResult = Readonly<{
    candidates: readonly AgentExternalSessionCandidate[];
}>;

export type AgentExternalSessionsResolveLinkIdentityRequest = AgentExternalSessionsInvocation & Readonly<{
    source: AgentExternalSessionSource;
    remoteSessionId: string;
    linkData?: AgentExternalSessionLinkData;
}>;
export type AgentExternalSessionsResolveLinkedIdentityRequest = AgentExternalSessionsInvocation & Readonly<{
    source: AgentExternalSessionSource;
    remoteSessionId: string;
    linkData: AgentExternalSessionLinkData;
}>;
export type AgentExternalSessionsResolvedIdentity = Readonly<{
    /**
     * Fully resolved source for all transcript calls. The host persists
     * `linkData`, feeds it back through `resolveLinkedIdentity` after reload,
     * and then forwards this returned source rather than passing two
     * independently authoritative candidate identities to transcript methods.
     */
    source: AgentExternalSessionSource;
    remoteSessionId: string;
    linkData: AgentExternalSessionLinkData;
    /**
     * Transient, source-owned absolute directories for media paths emitted by
     * this resolved identity. The host validates this evidence at admission
     * and must not copy it into persisted link data or transcript records.
     */
    transcriptMediaReadRoots?: readonly string[];
}>;

export type AgentExternalSessionsPageTranscriptRequest = AgentExternalSessionsInvocation & Readonly<{
    maxSerializedBytes: number;
    /** Optional process-local watch facts; safely ignorable, never path authority. */
    observation?: AgentExternalSessionObservationReconcileResourceRequest['observation'];
    /** Host-stamped availability of deferred materialization in the admitted Session. */
    transcriptMediaAvailable?: true;
    /** Forward terminal catch-up may include ordered nonvisual source evidence. */
    projection?: 'terminal';
    source: AgentExternalSessionSource;
    remoteSessionId: string;
    /** Optional selected preview item. Readers may ignore it; available-only
     * history must remain explicitly truncated and cannot establish a tail. */
    sourceItemId?: string;
    direction: 'older' | 'newer';
    cursor?: string;
    maxItems: number;
}>;
export type AgentExternalSessionsReadAfterTranscriptRequest = AgentExternalSessionsInvocation & Readonly<{
    maxSerializedBytes: number;
    /** Optional process-local watch facts; safely ignorable, never path authority. */
    observation?: AgentExternalSessionObservationReconcileResourceRequest['observation'];
    /** Host-stamped availability of deferred materialization in the admitted Session. */
    transcriptMediaAvailable?: true;
    /** Terminal consumers also receive ordered nonvisual source evidence. */
    projection?: 'terminal';
    source: AgentExternalSessionSource;
    remoteSessionId: string;
    cursor: string;
    maxItems: number;
}>;
export type AgentExternalSessionsReadAfterDiagnostic = Readonly<{
    code: string;
    severity: 'benign' | 'required';
    count: number;
    /**
     * Bounded source-local numeric positions (for example line numbers or byte
     * offsets). Raw source content and paths are never diagnostics.
     */
    positions: readonly number[];
}>;
export type AgentExternalSessionsReadAfterTranscriptResult =
    | Readonly<{ outcome: 'already_current' }>
    | Readonly<{
        outcome: 'advanced';
        items: readonly (AgentExternalSessionTranscriptItem | AgentExternalSessionTerminalObservation)[];
        nextCursor: string;
        boundary: string;
        hasMore: boolean;
        diagnostics?: readonly AgentExternalSessionsReadAfterDiagnostic[];
    }>
    | Readonly<{ outcome: 'gap_or_cursor_expired' }>
    | Readonly<{ outcome: 'source_replaced' }>
    | Readonly<{ outcome: 'source_unavailable' }>
    | Readonly<{
        outcome: 'read_failed';
        diagnostics?: readonly AgentExternalSessionsReadAfterDiagnostic[];
    }>;
export type AgentExternalSessionsTranscriptPage = Readonly<{
    items: readonly (AgentExternalSessionTranscriptItem | AgentExternalSessionTerminalObservation)[];
    nextCursor: string | null;
    tailCursor?: string | null;
    /** A source narrowed to the exact record this tail cursor was minted from. */
    tailCursorSource?: AgentExternalSessionSource;
    hasMore?: boolean;
    truncated?: boolean;
    /** Source-owned loss evidence; the host logs only its closed safe codes. */
    diagnostics?: readonly AgentExternalSessionsReadAfterDiagnostic[];
}>;

/**
 * Public External Sessions auxiliary for one manifest-declared Agent local id.
 * Host policy, generation fencing, cancellation, deadline, and result bounds are
 * enforced by the canonical invocation owner; contributions must honor the same
 * explicit inputs and must not add lifecycle/control operations here.
 */
export type AgentExternalSessionsMaterializeTranscriptMediaRequest = AgentExternalSessionsInvocation & Readonly<{
    maxSerializedBytes: number;
    source: AgentExternalSessionSource;
    remoteSessionId: string;
    itemId: string;
    sourceMessageId: string;
    toolCallId: string;
    cursor: string;
    /** Host-stamped current Session authority; never supplied by a transcript reader. */
    media: Pick<SessionMediaService, 'publishToolResultMedia'>;
}>;

type AgentLocalHistoryResult<T> = AgentExternalSessionsResult<T> | Promise<AgentExternalSessionsResult<T>>;
type AgentLocalHistoryIdentity = Readonly<{ remoteSessionId: string; linkData?: AgentExternalSessionLinkData }>;
type AgentLocalHistoryDescriptionIdentity = AgentLocalHistoryIdentity & Readonly<{
    /** Known segments from listCandidates; the provider verifies each path for this identity. */
    paths?: readonly string[];
}>;
type AgentLocalHistorySourceRequest = AgentExternalSessionsInvocation & Readonly<{ source: AgentExternalSessionSource }>;
type AgentLocalHistoryRetentionRequest = AgentLocalHistorySourceRequest & Readonly<{
    /** Read this Agent's Account settings from the current invocation generation. Null means unavailable. */
    readAccountSettings?: () => Promise<Readonly<Record<string, unknown>> | null>;
}>;

/** Native history facts for the host's Machine Storage owner. Paths stay on the Machine. */
export type AgentLocalHistoryContribution = Readonly<{
    storage: 'files' | 'database';
    /** Per-source storage kind when this Agent has several kinds, or null for a nonlocal source. */
    storageForSource?(source: AgentExternalSessionSource): 'files' | 'database' | null;
    /** Physical roots owned by this configured source; metadata only. */
    resolveRoots?(request: AgentLocalHistorySourceRequest): AgentLocalHistoryResult<Readonly<{ roots: readonly string[] }>>;
    /** Resolve authoritative native identities for scoped Storage paths. */
    findCandidates?(request: AgentLocalHistorySourceRequest & Readonly<{
        paths: readonly string[];
    }>): AgentLocalHistoryResult<Readonly<{ candidates: readonly AgentExternalSessionCandidate[] }>>;
    describeLogs(request: AgentLocalHistorySourceRequest & Readonly<{
        candidates: readonly AgentLocalHistoryDescriptionIdentity[];
        /** Snooze due reads need only the primary log's metadata. */
        includeCompanions?: false;
    }>): AgentLocalHistoryResult<Readonly<{ logs: readonly Readonly<{
        remoteSessionId: string;
        exists: boolean;
        sizeBytes: number | null;
        subagentTranscripts: number | null;
        paths: readonly string[] | null;
        mtimeMs: number | null;
    }>[] }>>;
    retention?: Readonly<{
        read(request: AgentLocalHistoryRetentionRequest): AgentLocalHistoryResult<Readonly<{
            currentDays: number | null;
            never: boolean;
            defaultDays: number;
            minDays: number;
            presets: readonly number[];
            neverDays: number | null;
            writable: boolean;
            blockedReason?: 'managed' | 'unreadable';
            /** Native paths whose changes can invalidate this result. The host keeps these local. */
            watchPaths?: readonly string[];
        }>>;
        write(request: AgentLocalHistoryRetentionRequest & Readonly<{ days: number | 'never'; expectedCurrentDays?: number | null }>): AgentLocalHistoryResult<Readonly<{
            currentDays: number | null;
            never: boolean;
        }>>;
    }>;
    /** Available only when touching native activity delays the Agent's own sweep. */
    keep?(request: AgentLocalHistorySourceRequest & AgentLocalHistoryIdentity): AgentLocalHistoryResult<Readonly<{
        activityMs: number;
        touchedMtimeMs: number;
        /** The source-owned locator an exact later description can validate. */
        linkData?: AgentExternalSessionLinkData;
    }>>;
    /** Only database stores remove sessions directly. File stores use the Storage pile. */
    remove?(request: AgentLocalHistorySourceRequest & AgentLocalHistoryIdentity & Readonly<{
        managedEndpointDelete?: AgentLocalHistoryManagedEndpointDelete;
    }>): AgentLocalHistoryResult<Readonly<{ removed: boolean }>>;
}>;

/** Standard ACP history served by the host for one declared External Sessions source. */
type AgentExternalAcpHistoryDeclaration = Readonly<{
    sourceKind: string;
    transport: AgentAcpRuntimeOptions['transport'];
    /** Provider-specific metadata applied to both list and load. */
    requestMetadata?: AgentExternalSessionLinkData;
    /** Classify the provider's source evidence in its returned SessionInfo metadata. */
    acceptsListedSession(metadata: Readonly<Record<string, unknown>> | null): boolean;
    /** An executable that needs an isolated agent-config root gets an empty host-owned directory. */
    emptyConfigDirectoryEnvKey?: string;
}>;

export type AgentExternalSessionsContribution = Readonly<{
    /** Resolve an admitted linked history to the primary file a native importer consumes. */
    resolveNativeImportSource?(
        request: AgentExternalSessionNativeImportSourceRequest,
    ): Promise<AgentExternalSessionsResult<AgentExternalSessionNativeImportSource>>;
    nativeImport?: AgentExternalSessionNativeImport;
    acpHistory?: AgentExternalAcpHistoryDeclaration;
    localHistory?: AgentLocalHistoryContribution;
    /** Called only for an image-bearing item accepted by the ordered Session importer. */
    materializeTranscriptMedia?(
        request: AgentExternalSessionsMaterializeTranscriptMediaRequest,
    ): Promise<AgentExternalSessionsResult<Readonly<{ status: 'published' }>>>;

    /** Source-wide numeric accounting, invoked only under host-owned machine/source consent. */
    readAccounting?(
        request: AgentExternalSessionsReadAccountingRequest,
    ): AgentExternalSessionsResult<AgentExternalSessionsReadAccountingResult>
        | Promise<AgentExternalSessionsResult<AgentExternalSessionsReadAccountingResult>>;
    resolveSource(
        request: AgentExternalSessionsResolveSourceRequest,
    ): AgentExternalSessionsResult<AgentExternalSessionsResolveSourceResult>
        | Promise<AgentExternalSessionsResult<AgentExternalSessionsResolveSourceResult>>;
    listCandidates(
        request: AgentExternalSessionsListCandidatesRequest,
    ): AgentExternalSessionsResult<AgentExternalSessionsListCandidatesResult>
        | Promise<AgentExternalSessionsResult<AgentExternalSessionsListCandidatesResult>>;
    /** Rows from a `logFacts` listing keep those facts here; rows without them were already listed with their titles. */
    hydrateCandidates?(
        request: AgentExternalSessionsHydrateCandidatesRequest,
    ): AgentExternalSessionsResult<AgentExternalSessionsHydrateCandidatesResult>
        | Promise<AgentExternalSessionsResult<AgentExternalSessionsHydrateCandidatesResult>>;
    resolveLinkIdentity(
        request: AgentExternalSessionsResolveLinkIdentityRequest,
    ): AgentExternalSessionsResult<AgentExternalSessionsResolvedIdentity>
        | Promise<AgentExternalSessionsResult<AgentExternalSessionsResolvedIdentity>>;
    resolveLinkedIdentity(
        request: AgentExternalSessionsResolveLinkedIdentityRequest,
    ): AgentExternalSessionsResult<AgentExternalSessionsResolvedIdentity>
        | Promise<AgentExternalSessionsResult<AgentExternalSessionsResolvedIdentity>>;
    pageTranscript(
        request: AgentExternalSessionsPageTranscriptRequest,
    ): AgentExternalSessionsResult<AgentExternalSessionsTranscriptPage>
        | Promise<AgentExternalSessionsResult<AgentExternalSessionsTranscriptPage>>;
    readAfterTranscript(
        request: AgentExternalSessionsReadAfterTranscriptRequest,
    ): AgentExternalSessionsResult<AgentExternalSessionsReadAfterTranscriptResult>
        | Promise<AgentExternalSessionsResult<AgentExternalSessionsReadAfterTranscriptResult>>;
    /**
     * Declares the managed service that serves this source's managed endpoint
     * when the contribution owns one, so a read does not depend on a live
     * Session runner happening to have started the same server.
     *
     * This is a declaration, not a capability: the contribution returns a
     * specification and never receives `ManagedServices`, a handle, or a base
     * URL. The host owns admission, credential minting, supervision, reuse and
     * teardown, and refuses a spawn whose client access is not host-minted.
     * Return `null` for a source the contribution reaches directly.
     */
    resolveManagedEndpointService?(
        request: AgentExternalSessionsManagedEndpointServiceRequest,
    ): Promise<ManagedServiceSpec | null> | ManagedServiceSpec | null;
}>;

export type AgentExternalSessionsManagedEndpointServiceRequest = Readonly<{
    source: AgentExternalSessionSource;
    signal: AbortSignal;
    /**
     * Host-stamped execution authority for this declaration, carrying the same
     * manifest-declared process/tool grants as every other Agent invocation.
     *
     * A declaration that spawns a process may need to know which executable the
     * host will actually resolve for it — an Agent CLI whose generations serve
     * different routes cannot otherwise state a health check the child will
     * answer. Resolving it here keeps that one fact behind both the declared
     * readiness check and the requests the contribution later makes against the
     * running server, instead of each guessing separately.
     */
    exec: ExecService;
}>;
