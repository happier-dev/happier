import { createHash } from 'node:crypto';
import { z } from 'zod/mini';
import { AgentLocalHistoryRetentionV1Schema, LocalHistoryRetentionSetResultV1Schema } from '@happier-dev/protocol/storage/localHistoryV1';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { EXTERNAL_SESSIONS_CANDIDATE_PAGE_MAX_ITEMS } from '@happier-dev/protocol/sessions/external/candidatePageLimit';

import { AgentExternalSessionTranscriptRawRecordSchema, ExternalSessionUserProjectionSchema } from '@happier-dev/protocol/sessions/messages/agentExternalSessionTranscriptRawRecord';
import { ExternalSessionCandidateThreadV1Schema, ExternalSessionCandidateMatchV1Schema, ExternalSessionsCandidatesSearchTermSchema, ExternalSessionsContentCoverageSchema, MAX_EXTERNAL_SESSION_CANDIDATE_TITLE_CODE_UNITS } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { EXTERNAL_SESSION_HOST_CURSOR_PREFIX_V1, ExternalSessionProducerReadAfterBoundarySchema, ExternalSessionProducerReadDiagnosticsSchema } from '@happier-dev/protocol/sessions/external/secureRefreshV1';
import { ExternalSessionToolResultMediaReferenceV1Schema, ExternalSessionTranscriptItemIdV1Schema, ExternalSessionTranscriptMediaReadRootsSchema, ExternalSessionTerminalSourceObservationV1Schema, ExternalSessionTranscriptSourceTimestampV1Schema } from '@happier-dev/protocol/sessions/external/sourceTranscriptItemV1';
import { SidechainIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import { ExternalSessionRefSchema, ExternalSessionsSourceSchema } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import { isCanonicalAbsoluteObservationFilePath } from '@happier-dev/protocol/sessions/external/externalAgentObservationV1';
import { AgentExternalSessionAccountingSourceSchema, AgentExternalSessionAccountingChangedNativeSessionIdsSchema, AgentExternalSessionsReadAccountingResultSchema } from '@happier-dev/protocol/sessions/external/accounting';
import { MAX_EXTERNAL_SESSIONS_SOURCE_KIND_CODE_UNITS } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import { MAX_PLUGIN_AGENT_EXTERNAL_SESSION_LINK_DATA_BYTES, PluginAgentExternalSessionLinkDataSchema } from '@happier-dev/protocol/plugins/contributions/agentExternalSessions';
import { resolveTranscriptBodySemanticEvent, SessionMessageRoleSchema } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import type { AgentExternalSessionTranscriptRawRecord, PluginAgentExternalSessionLinkData, PluginSourceCustodyV1, SessionMessageRole } from '@happier-dev/protocol';
import type {
    AgentExternalSessionTranscriptItem,
    AgentExternalSessionTerminalObservation,
    AgentExternalSessionsContribution,
    AgentExternalSessionsInvocation,
    AgentExternalSessionsFailureCode,
    AgentExternalSessionsManagedEndpointRead,
    AgentExternalSessionsResult,
    AgentExternalSessionsRipgrep,
    AgentLocalHistoryContribution,
    AgentLocalHistoryManagedEndpointDelete,
} from '@happier-dev/plugin-sdk/sessions/external';
import { DEFAULT_EXTERNAL_SESSIONS_PAGE_BYTES, getAgentExternalSessionsInvocationFailure, isAgentExternalSessionsFailureCode, runWithSessionInputPromptUserTextReader } from '@happier-dev/plugin-sdk/sessions/external';
import { createCodingSessionInputPromptUserTextReader } from '@/agent/prompting/coding/providerPromptBehaviorRegistry';
import type { SessionMediaService } from '@happier-dev/plugin-sdk/sessions';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import type {
    AgentExternalSessionCandidate,
    AgentExternalSessionSource,
    AgentExternalSessionsListCandidatesResult,
    AgentExternalSessionsHydrateCandidatesRequest,
    AgentExternalSessionsHydrateCandidatesResult,
    AgentExternalSessionsReadAfterTranscriptResult,
    AgentExternalSessionsReadAccountingRequest,
    AgentExternalSessionsReadAccountingResult,
    AgentExternalSessionsResolveSourceResult,
    AgentExternalSessionsResolvedIdentity,
    AgentExternalSessionsTranscriptPage,
} from '@happier-dev/plugin-sdk/sessions/external';

import { measureSerializedValidatedStrictPluginJsonUtf8Bytes } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { run as runPackagedRipgrep } from '@/integrations/ripgrep';
import { logger } from '@/ui/logger';
import { preservesExternalSessionSourceIdentity } from './sourceIdentity';

import {
    serializeManagedServiceEndpointReadRequestHeaders,
} from '@/agent/runtime/session/process/managedServiceEndpointReadHeaders';
import {
    filesystemPathComparisonKey,
    isFilesystemPathAbsolute,
    normalizeFilesystemPathForPolicy,
} from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';

export const EXTERNAL_SESSIONS_INVOCATION_POLICY = Object.freeze({
    listCandidates: Object.freeze({ maxItems: EXTERNAL_SESSIONS_CANDIDATE_PAGE_MAX_ITEMS, maxSerializedBytes: 1_048_576 }),
    pageTranscript: Object.freeze({ maxItems: 200, maxSerializedBytes: DEFAULT_EXTERNAL_SESSIONS_PAGE_BYTES }),
    readAfterTranscript: Object.freeze({ maxItems: 200, maxSerializedBytes: DEFAULT_EXTERNAL_SESSIONS_PAGE_BYTES }),
    sourceKindMaxCodeUnits: MAX_EXTERNAL_SESSIONS_SOURCE_KIND_CODE_UNITS,
    titleMaxCodeUnits: MAX_EXTERNAL_SESSION_CANDIDATE_TITLE_CODE_UNITS,
    titleShownCodeUnits: 120,
    sourceMaxSerializedBytes: MAX_PLUGIN_AGENT_EXTERNAL_SESSION_LINK_DATA_BYTES,
});

type ContributionIdentity = Readonly<{
    pluginId: string;
    agentId: string;
    occurrenceId: string;
    contributionQualifiedId: string;
    sourceCustody: PluginSourceCustodyV1;
}>;

/** The host resolves this from a retained row's admitted materialization. */
export type RetainedExternalSessionNativeHome = Readonly<{ environmentKey: string; root: string }>;

export type AgentExternalSessionsManagedEndpointReadHost = (
    input: Readonly<{
        identity: ContributionIdentity;
        source: AgentExternalSessionSource;
        signal: AbortSignal;
        retainCleanup?: RetainExternalSessionsOperationCleanup;
        nativeHome?: RetainedExternalSessionNativeHome;
    }>,
) => Promise<AgentExternalSessionsManagedEndpointRead>;

export type AgentLocalHistoryManagedEndpointDeleteHost = (
    input: Parameters<AgentExternalSessionsManagedEndpointReadHost>[0],
) => Promise<AgentLocalHistoryManagedEndpointDelete>;

export function createUnavailableAgentExternalSessionsManagedEndpointRead(): () => Promise<never> {
    return Object.freeze(async () => {
        throw new Error('Agent External Sessions managed endpoint read is unavailable');
    });
}

function readManagedEndpointResponseByteBudget(
    value: number | undefined,
): number | undefined {
    if (value === undefined) return undefined;
    if (!Number.isSafeInteger(value) || value < 1) {
        throw new TypeError(
            'Agent External Sessions managed endpoint response byte budget must be a positive safe integer',
        );
    }
    return value;
}

function createManagedEndpointResponseByteBudgetError(maxResponseBytes: number): Error {
    return new Error(
        `Agent External Sessions managed endpoint response exceeds its ${maxResponseBytes}-byte operation budget`,
    );
}

function boundManagedEndpointResponseBody(
    response: Awaited<ReturnType<AgentExternalSessionsManagedEndpointRead>>,
    maxResponseBytes: number | undefined,
): Awaited<ReturnType<AgentExternalSessionsManagedEndpointRead>> {
    if (maxResponseBytes === undefined || response.body === null) return response;

    type ManagedEndpointReader = ReturnType<NonNullable<typeof response.body>['getReader']>;
    let reader: ManagedEndpointReader | null = response.body.getReader();
    let settled = false;
    let readerReleased = false;
    let receivedBytes = 0;
    const releaseReader = (activeReader: ManagedEndpointReader): void => {
        if (reader === activeReader) reader = null;
        if (readerReleased) return;
        readerReleased = true;
        activeReader.releaseLock();
    };
    const cancelReader = async (reason: unknown): Promise<void> => {
        if (settled) return;
        settled = true;
        const activeReader = reader;
        if (!activeReader) return;
        try {
            await activeReader.cancel(reason);
        } catch {
            // The operation budget remains authoritative even if the transport
            // cannot acknowledge cancellation.
        } finally {
            releaseReader(activeReader);
        }
    };
    const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
            const activeReader = reader;
            if (!activeReader) {
                controller.close();
                return;
            }
            try {
                const result = await activeReader.read();
                if (result.done) {
                    settled = true;
                    releaseReader(activeReader);
                    controller.close();
                    return;
                }
                if (result.value.byteLength > maxResponseBytes - receivedBytes) {
                    const error = createManagedEndpointResponseByteBudgetError(
                        maxResponseBytes,
                    );
                    await cancelReader(error);
                    controller.error(error);
                    return;
                }
                receivedBytes += result.value.byteLength;
                controller.enqueue(result.value);
            } catch (error) {
                settled = true;
                releaseReader(activeReader);
                controller.error(error);
            }
        },
        async cancel(reason) {
            await cancelReader(reason);
        },
    });
    return Object.freeze({ ...response, body });
}

type WithoutHostStampedInvocationServices<T> = T extends unknown
    ? Omit<T, 'managedEndpointRead' | 'managedEndpointDelete' | 'exec' | 'ripgrep' | 'media' | 'transcriptMediaAvailable' | 'readAccountSettings'>
    : never;

/**
 * Host-facing facade. The host supplies only the ordinary operation input; the
 * generation-bound owner stamps the capability into the plugin leaf request.
 */
export type BoundedAgentExternalSessionsContribution = Readonly<{
    [Method in keyof AgentExternalSessionsContribution as Method extends 'localHistory' | 'nativeImport' ? never : Method]:
        NonNullable<AgentExternalSessionsContribution[Method]> extends (
            request: infer Request,
        ) => infer Result
            ? (request: WithoutHostStampedInvocationServices<Request>) => Result
            : never;
}> & Readonly<{
    localHistory?: BoundedAgentLocalHistoryContribution;
    supportsCandidateHydration: boolean;
    hydrateCandidates(request: WithoutHostStampedInvocationServices<AgentExternalSessionsHydrateCandidatesRequest>): Promise<AgentExternalSessionsResult<AgentExternalSessionsHydrateCandidatesResult>>;
    supportsAccounting: boolean;
    supportsTranscriptMedia: boolean;
    readAccounting(request: WithoutHostStampedInvocationServices<AgentExternalSessionsReadAccountingRequest>): Promise<AgentExternalSessionsResult<AgentExternalSessionsReadAccountingResult>>;
}>;

type BoundedLocalHistoryOperation<T> = NonNullable<T> extends (
    request: infer Request,
) => AgentExternalSessionsResult<infer Value> | Promise<AgentExternalSessionsResult<infer Value>>
    ? (request: WithoutHostStampedInvocationServices<Request>) => Promise<AgentExternalSessionsResult<Value>>
    : never;

export type BoundedAgentLocalHistoryContribution = Readonly<{
    storage: AgentLocalHistoryContribution['storage'];
    storageForSource: (source: AgentExternalSessionSource) => AgentLocalHistoryContribution['storage'] | null;
    describeLogs: BoundedLocalHistoryOperation<AgentLocalHistoryContribution['describeLogs']>;
    resolveRoots?: BoundedLocalHistoryOperation<AgentLocalHistoryContribution['resolveRoots']>;
    findCandidates?: BoundedLocalHistoryOperation<AgentLocalHistoryContribution['findCandidates']>;
    retention?: {
        read: BoundedLocalHistoryOperation<NonNullable<AgentLocalHistoryContribution['retention']>['read']>;
        write: BoundedLocalHistoryOperation<NonNullable<AgentLocalHistoryContribution['retention']>['write']>;
    };
    keep?: BoundedLocalHistoryOperation<AgentLocalHistoryContribution['keep']>;
    remove?: BoundedLocalHistoryOperation<AgentLocalHistoryContribution['remove']>;
}>;

function readFaultName(error: unknown): string {
    return !(error instanceof Error) ? typeof error : 'code' in error ? String(error.code) : error.name;
}

export async function bindAgentExternalSessionsManagedEndpointRead(input: Readonly<{
    identity: ContributionIdentity;
    source: AgentExternalSessionSource;
    signal: AbortSignal;
    isCurrent(): boolean;
    retirementSignal: AbortSignal;
    host?: AgentExternalSessionsManagedEndpointReadHost;
    retainCleanup?: RetainExternalSessionsOperationCleanup;
    connectedAccount?: boolean;
    maxResponseBytes?: number;
}>): Promise<AgentExternalSessionsManagedEndpointRead> {
    const unavailable = createUnavailableAgentExternalSessionsManagedEndpointRead();
    const maxResponseBytes = readManagedEndpointResponseByteBudget(input.maxResponseBytes);
    if (!input.isCurrent() || input.retirementSignal.aborted) {
        return unavailable;
    }
    if (input.signal.aborted || !input.host) return unavailable;
    // An invocation may resolve metadata without ever reading the endpoint.
    // Retain the exact binding for this operation, acquiring it only on demand;
    // cross-operation service reuse remains owned by managedServicesOwner.
    let exactRead: Promise<AgentExternalSessionsManagedEndpointRead> | undefined;
    const acquire = async (): Promise<AgentExternalSessionsManagedEndpointRead> => {
        try {
            return await input.host!({
                identity: input.identity,
                source: input.source,
                signal: input.signal,
                ...(input.retainCleanup ? { retainCleanup: input.retainCleanup } : {}),
            });
        } catch (error) {
            // The contribution words its own answer, so the cause is kept in this log.
            if (!input.signal.aborted) logger.warnLocalFile('[ExternalSessions] managed endpoint failed', { fault: readFaultName(error) });
            throw error;
        }
    };
    type Read = AgentExternalSessionsManagedEndpointRead;
    const perform = async <Request extends Readonly<{ headers?: Readonly<Record<string, string>> }>>(
        request: Request,
        send: (read: Read, request: Request) => ReturnType<Read>,
    ) => {
        if (input.signal.aborted) throw input.signal.reason;
        const requestHeaders = serializeManagedServiceEndpointReadRequestHeaders(
            request.headers,
        );
        const admittedRequest = request.headers === undefined
            ? request
            : Object.freeze({
                ...request,
                headers: requestHeaders,
            });
        if (input.signal.aborted) throw input.signal.reason;
        exactRead ??= acquire();
        const read = await exactRead;
        if (input.signal.aborted) throw input.signal.reason;
        const response = await send(read, admittedRequest);
        if (input.signal.aborted) {
            await response.body?.cancel().catch(() => undefined);
            throw input.signal.reason;
        }
        return boundManagedEndpointResponseBody(response, maxResponseBytes);
    };
    const read: Read = request => perform(request, (endpoint, admitted) => endpoint(admitted));
    if (!input.connectedAccount) return Object.freeze(read);
    const fromConnectedAccount: NonNullable<Read['fromConnectedAccount']> = request => perform(request, (endpoint, admitted) => {
        if (!endpoint.fromConnectedAccount) return unavailable();
        return endpoint.fromConnectedAccount(admitted);
    });
    return Object.freeze(Object.assign(read, { fromConnectedAccount }));
}

type CursorScope = Readonly<{
    method: 'listCandidates' | 'pageTranscript' | 'readAfterTranscript';
    source: AgentExternalSessionSource;
    sourceDigest?: string;
    maxSerializedBytes: number;
    remoteSessionId?: string;
}>;

type QualifiedCursorV1 = Readonly<{
    v: 1;
    p: string;
    a: string;
    g: string;
    s: string;
    t?: string;
    m: CursorScope['method'];
    r: string | null;
    c: string;
}>;

type StrictRecord = Readonly<Record<string, unknown>>;

const invalidRequest = (): AgentExternalSessionsResult<never> => Object.freeze({
    ok: false,
    code: 'invalid_request',
    retryable: false,
});
const agentError = (reason?: string): AgentExternalSessionsResult<never> => Object.freeze({
    ok: false,
    code: 'agent_error',
    retryable: false,
    ...(reason ? { message: `external_sessions_${reason}` } : {}),
});
const cancelled = (): AgentExternalSessionsResult<never> => Object.freeze({
    ok: false,
    code: 'cancelled',
    retryable: false,
});
const unavailable = (): AgentExternalSessionsResult<never> => Object.freeze({
    ok: false,
    code: 'unavailable',
    retryable: true,
});
const timeout = (): AgentExternalSessionsResult<never> => Object.freeze({
    ok: false,
    code: 'timeout',
    retryable: true,
});

const STRICT_RECORD_CANDIDATE_KEYS: ReadonlySet<string> = new Set([
    'remoteSessionId', 'updatedAtMs',
    'title', 'cwd', 'messageCount', 'createdAtMs', 'archived', 'thread', 'linkData',
    'resolvedSource', 'candidateIndexState', 'match', 'logFacts',
]);
const STRICT_RECORD_LOG_FACTS_KEYS: ReadonlySet<string> = new Set([
    'sizeBytes', 'primaryPath', 'relatedPaths', 'segments',
]);
const STRICT_RECORD_LOG_SEGMENT_KEYS: ReadonlySet<string> = new Set(['path', 'sizeBytes']);
const STRICT_RECORD_TRANSCRIPT_ITEM_KEYS: ReadonlySet<string> = new Set([
    'id', 'raw',
    'createdAtMs', 'localId', 'sidechainId', 'messageRole', 'userProjection', 'toolResultMedia',
]);
const STRICT_RECORD_QUALIFIED_CURSOR_KEYS: ReadonlySet<string> = new Set([
    'v', 'p', 'a', 'g', 's', 'm', 'r', 'c', 't',
]);
const STRICT_RECORD_FAILURE_KEYS: ReadonlySet<string> = new Set(['ok', 'code', 'message', 'retryable']);
const STRICT_RECORD_RESOLVE_SOURCE_KEYS: ReadonlySet<string> = new Set([
    'source', 'transcriptMediaReadRoots', 'accountingSource',
]);
const STRICT_RECORD_LIST_CANDIDATES_KEYS: ReadonlySet<string> = new Set([
    'candidates', 'nextCursor', 'searchIncomplete', 'contentCoverage',
]);
const STRICT_RECORD_CANDIDATES_ONLY_KEYS: ReadonlySet<string> = new Set(['candidates']);
const HISTORY_ABSOLUTE_PATH_SCHEMA = z.string().check(z.refine(isFilesystemPathAbsolute));
const HISTORY_ABSOLUTE_PATHS_SCHEMA = z.array(HISTORY_ABSOLUTE_PATH_SCHEMA);
const HISTORY_BYTE_COUNT_SCHEMA = z.number().check(z.int(), z.nonnegative());
const HISTORY_TIMESTAMP_SCHEMA = z.number().check(z.nonnegative());
const HISTORY_REMOVED_SCHEMA = z.strictObject({ removed: z.boolean() });
const HISTORY_ROOTS_SCHEMA = z.strictObject({ roots: HISTORY_ABSOLUTE_PATHS_SCHEMA });
const HISTORY_LOGS_SCHEMA = z.strictObject({ logs: z.array(z.strictObject({
    remoteSessionId: z.string(), exists: z.boolean(), sizeBytes: z.nullable(HISTORY_BYTE_COUNT_SCHEMA),
    subagentTranscripts: z.nullable(HISTORY_BYTE_COUNT_SCHEMA), paths: z.nullable(HISTORY_ABSOLUTE_PATHS_SCHEMA),
    mtimeMs: z.nullable(HISTORY_TIMESTAMP_SCHEMA),
})) });
const HISTORY_KEEP_RESULT_SCHEMA = z.strictObject({
    activityMs: HISTORY_TIMESTAMP_SCHEMA, touchedMtimeMs: HISTORY_TIMESTAMP_SCHEMA,
    linkData: z.optional(PluginAgentExternalSessionLinkDataSchema),
});
const STRICT_RECORD_RESOLVED_IDENTITY_KEYS: ReadonlySet<string> = new Set([
    'source', 'remoteSessionId', 'linkData', 'transcriptMediaReadRoots',
]);
const STRICT_RECORD_TRANSCRIPT_PAGE_KEYS: ReadonlySet<string> = new Set([
    'items', 'nextCursor', 'tailCursor', 'tailCursorSource', 'hasMore', 'truncated', 'diagnostics',
]);
const STRICT_RECORD_READ_AFTER_ANY_KEYS: ReadonlySet<string> = new Set([
    'outcome', 'items', 'nextCursor', 'boundary', 'hasMore', 'diagnostics',
]);
const STRICT_RECORD_OUTCOME_ONLY_KEYS: ReadonlySet<string> = new Set(['outcome']);
const STRICT_RECORD_READ_FAILED_KEYS: ReadonlySet<string> = new Set(['outcome', 'diagnostics']);
const STRICT_RECORD_RESULT_ENVELOPE_KEYS: ReadonlySet<string> = new Set(['ok', 'value']);
const STRICT_RECORD_STATUS_ONLY_KEYS: ReadonlySet<string> = new Set(['status']);

function readStrictRecord(
    value: unknown,
    allowed: ReadonlySet<string>,
): StrictRecord | null {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    const keys = Reflect.ownKeys(value);
    for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index];
        if (typeof key !== 'string' || !allowed.has(key)) return null;
    }
    return value as StrictRecord;
}

/**
 * Protocol owns the external-session source grammar: the strict-JSON copy, the
 * bounded depth/entry/byte budget and the trimmed `kind` rule all live in
 * `ExternalSessionsSourceSchema`. This wrapper admits host- and
 * contribution-supplied sources through that one parser so every reader in the
 * corridor measures the same source the same way.
 */
function parseSource(value: unknown): AgentExternalSessionSource | null {
    const parsed = ExternalSessionsSourceSchema.safeParse(value);
    return parsed.success ? parsed.data as AgentExternalSessionSource : null;
}

function parseLinkData(value: unknown): PluginAgentExternalSessionLinkData | null {
    const parsed = PluginAgentExternalSessionLinkDataSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

/**
 * Single admission point for current Agent-contribution transcript output.
 * Persisted Session history keeps its separate provenance-pinned compatibility
 * reader; current producers must emit this exact envelope.
 */
function parseTranscriptRawRecord(value: unknown): AgentExternalSessionTranscriptRawRecord | null {
    try {
        const parsed = AgentExternalSessionTranscriptRawRecordSchema.safeParse(value);
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

function parseBoundedString(value: unknown, maximum: number): string | null {
    return typeof value === 'string'
        && value.length > 0
        && value.length <= maximum
        ? value
        : null;
}

function parseRemoteSessionId(value: unknown): string | null {
    const parsed = ExternalSessionRefSchema.shape.remoteSessionId.safeParse(value);
    return parsed.success ? parsed.data : null;
}

/**
 * Plugin leaves may declare source-owned directories, but only the host owns
 * the later real-path authorization of a concrete media file. Project this
 * platform-normalized evidence here so it cannot become link data or
 * a per-page metadata channel.
 */
function parseTranscriptMediaReadRoots(value: unknown): readonly string[] | undefined | null {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) return null;
    const roots: string[] = [];
    const seen = new Set<string>();
    for (const root of value) {
        if (
            typeof root !== 'string'
            || root.trim() !== root
            || root.includes('\0')
            || !isFilesystemPathAbsolute(root)
        ) {
            return null;
        }
        const normalized = normalizeFilesystemPathForPolicy(root);
        const key = filesystemPathComparisonKey(normalized);
        if (seen.has(key)) continue;
        seen.add(key);
        roots.push(normalized);
    }
    return ExternalSessionTranscriptMediaReadRootsSchema.safeParse(roots).success ? Object.freeze(roots) : null;
}

function parseOptionalSidechainId(value: unknown): string | null | undefined | false {
    if (value === undefined || value === null) return value;
    const parsed = SidechainIdSchema.safeParse(value);
    return parsed.success && typeof parsed.data === 'string' ? parsed.data : false;
}

function parseTimestamp(value: unknown): number | null {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function parseOptionalBoolean(value: unknown): boolean | undefined | null {
    return value === undefined || typeof value === 'boolean' ? value : null;
}

/** Agents often name a conversation by its whole first message. Linking stores the title on the Home, so only its start leaves this Machine. */
export function shortenExternalSessionTitle(title: string): string {
    const line = title.replace(/\s+/gu, ' ').trim();
    const maximum = EXTERNAL_SESSIONS_INVOCATION_POLICY.titleShownCodeUnits;
    return line.length <= maximum ? line : `${line.slice(0, maximum - 1).replace(/[\uD800-\uDBFF]$/u, '').trimEnd()}…`;
}

function parseCandidateDisplay(record: StrictRecord): Pick<AgentExternalSessionCandidate, 'title' | 'cwd' | 'messageCount'> | null {
    const title = record.title === undefined
        ? undefined
        : parseBoundedString(record.title, MAX_EXTERNAL_SESSION_CANDIDATE_TITLE_CODE_UNITS);
    const cwd = record.cwd === undefined ? undefined
        : typeof record.cwd === 'string' && record.cwd.trim() ? record.cwd : null;
    const messageCount = record.messageCount === undefined ? undefined : parseTimestamp(record.messageCount);
    if (title === null || (title !== undefined && title.trim().length === 0) || cwd === null || messageCount === null) {
        return null;
    }
    return {
        ...(title === undefined ? {} : { title: shortenExternalSessionTitle(title) }),
        ...(cwd === undefined ? {} : { cwd }),
        ...(messageCount === undefined ? {} : { messageCount }),
    };
}

function parseCandidate(value: unknown, admittedSource: AgentExternalSessionSource): AgentExternalSessionCandidate | null {
    const record = readStrictRecord(value, STRICT_RECORD_CANDIDATE_KEYS);
    if (!record) return null;
    const remoteSessionId = parseRemoteSessionId(record.remoteSessionId);
    const updatedAtMs = parseTimestamp(record.updatedAtMs);
    const display = parseCandidateDisplay(record);
    const createdAtMs = record.createdAtMs === undefined ? undefined : parseTimestamp(record.createdAtMs);
    const archived = parseOptionalBoolean(record.archived);
    const parsedThread = record.thread === undefined
        ? undefined
        : ExternalSessionCandidateThreadV1Schema.safeParse(record.thread);
    const thread = parsedThread === undefined ? undefined : !parsedThread.success ? null
        : parsedThread.data.parentTitle === undefined ? parsedThread.data
        : { ...parsedThread.data, parentTitle: shortenExternalSessionTitle(parsedThread.data.parentTitle) };
    const linkData = record.linkData === undefined ? undefined : parseLinkData(record.linkData);
    const resolvedSource = record.resolvedSource === undefined ? undefined : parseSource(record.resolvedSource);
    const candidateIndexState = record.candidateIndexState === undefined
        ? undefined
        : parseLinkData(record.candidateIndexState);
    const parsedMatch = record.match === undefined ? undefined : ExternalSessionCandidateMatchV1Schema.safeParse(record.match);
    const match = parsedMatch === undefined ? undefined : parsedMatch.success ? parsedMatch.data : null;
    const logFacts = record.logFacts === undefined ? undefined : parseLocalHistoryLogFacts(record.logFacts);
    if (
        remoteSessionId === null
        || updatedAtMs === null
        || display === null
        || createdAtMs === null
        || archived === null
        || thread === null
        || linkData === null
        || resolvedSource === null
        || (resolvedSource !== undefined && !preservesExternalSessionSourceIdentity(admittedSource, resolvedSource))
        || candidateIndexState === null
        || match === null
        || logFacts === null
    ) {
        return null;
    }
    return Object.freeze({
        remoteSessionId,
        updatedAtMs,
        ...display,
        ...(createdAtMs === undefined ? {} : { createdAtMs }),
        ...(archived === undefined ? {} : { archived }),
        ...(thread === undefined ? {} : { thread }),
        ...(linkData === undefined ? {} : { linkData }),
        ...(resolvedSource === undefined ? {} : { resolvedSource }),
        ...(candidateIndexState === undefined ? {} : { candidateIndexState }),
        ...(match === undefined ? {} : { match }),
        ...(logFacts === undefined ? {} : { logFacts }),
    });
}

function parseLocalHistoryLogFacts(value: unknown): AgentExternalSessionCandidate['logFacts'] | null {
    const record = readStrictRecord(value, STRICT_RECORD_LOG_FACTS_KEYS);
    if (!record) return null;
    const sizeBytes = record.sizeBytes === null ? null : parseTimestamp(record.sizeBytes);
    const primaryPath = record.primaryPath;
    if ((record.sizeBytes !== null && sizeBytes === null)
        || (primaryPath !== undefined && (typeof primaryPath !== 'string' || !isFilesystemPathAbsolute(primaryPath)))) return null;
    const relatedPaths: string[] = [];
    if (record.relatedPaths !== undefined) {
        if (!Array.isArray(record.relatedPaths)) return null;
        for (const path of record.relatedPaths) {
            if (typeof path !== 'string' || !isFilesystemPathAbsolute(path)) return null;
            relatedPaths.push(path);
        }
    }
    const segments: Array<{ path: string; sizeBytes: number }> = [];
    if (record.segments !== undefined) {
        if (!Array.isArray(record.segments)) return null;
        for (const segment of record.segments) {
            const parsed = readStrictRecord(segment, STRICT_RECORD_LOG_SEGMENT_KEYS);
            const segmentSize = parsed ? parseTimestamp(parsed.sizeBytes) : null;
            if (!parsed || typeof parsed.path !== 'string' || !isFilesystemPathAbsolute(parsed.path) || segmentSize === null) return null;
            segments.push({ path: parsed.path, sizeBytes: segmentSize });
        }
    }
    return Object.freeze({ sizeBytes, ...(primaryPath === undefined ? {} : { primaryPath }),
        ...(record.relatedPaths === undefined ? {} : { relatedPaths: Object.freeze(relatedPaths) }),
        ...(record.segments === undefined ? {} : { segments: Object.freeze(segments) }) });
}

/** Transcript item identity is owned by Protocol so it cannot differ by execution placement. */
function parseTranscriptItemId(value: unknown): string | null {
    const parsed = ExternalSessionTranscriptItemIdV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

function parseTranscriptItem(value: unknown, readUserText?: (text: string) => string, allowTranscriptMedia = false): AgentExternalSessionTranscriptItem | null {
    const record = readStrictRecord(value, STRICT_RECORD_TRANSCRIPT_ITEM_KEYS);
    if (!record) return null;
    const id = parseTranscriptItemId(record.id);
    const createdAtMs = record.createdAtMs === undefined
        ? undefined
        : (() => {
            const parsedCreatedAtMs = ExternalSessionTranscriptSourceTimestampV1Schema.safeParse(record.createdAtMs);
            return parsedCreatedAtMs.success ? parsedCreatedAtMs.data : null;
        })();
    const localId = record.localId === undefined || record.localId === null
        ? record.localId
        : parseTranscriptItemId(record.localId);
    const sidechainId = parseOptionalSidechainId(record.sidechainId);
    const role = record.messageRole === undefined || record.messageRole === null
        ? record.messageRole
        : SessionMessageRoleSchema.safeParse(record.messageRole).success
            ? record.messageRole as SessionMessageRole
            : false;
    const raw = parseTranscriptRawRecord(record.raw);
    const parsedUserProjection = record.userProjection === undefined
        ? undefined
        : ExternalSessionUserProjectionSchema.safeParse(record.userProjection);
    const userProjection = parsedUserProjection === undefined
        ? undefined
        : parsedUserProjection.success
            ? parsedUserProjection.data
            : null;
    const toolResultMedia = record.toolResultMedia === undefined ? undefined
        : ExternalSessionToolResultMediaReferenceV1Schema.safeParse(record.toolResultMedia);
    if (toolResultMedia && (!allowTranscriptMedia || !toolResultMedia.success)) return null;
    const derivedRole = raw?.role === 'user'
        ? 'user'
        : raw?.role === 'agent'
            ? resolveTranscriptBodySemanticEvent({
                protocol: 'acp',
                body: raw.content,
            })?.role ?? null
            : null;
    if (
        id === null
        || createdAtMs === null
        || (localId === null && record.localId !== null)
        || sidechainId === false
        || role === false
        || raw === null
        || derivedRole === null
        || (role !== undefined && role !== null && role !== derivedRole)
        || userProjection === null
        || (userProjection !== undefined && derivedRole !== 'user')
    ) return null;
    const displayUserText = raw.role === 'user' && readUserText ? readUserText(raw.content.text) : undefined;
    return Object.freeze({
        id,
        ...(createdAtMs === undefined ? {} : { createdAtMs }),
        raw,
        ...(raw.role !== 'user' || displayUserText === undefined || displayUserText === raw.content.text ? {} : { displayUserText }),
        ...(localId === undefined ? {} : { localId }),
        ...(sidechainId === undefined ? {} : { sidechainId }),
        ...(role === undefined ? {} : { messageRole: role }),
        ...(userProjection === undefined ? {} : { userProjection }),
        ...(toolResultMedia?.success ? { toolResultMedia: toolResultMedia.data } : {}),
    });
}

function sourceDigest(source: AgentExternalSessionSource): string {
    return createHash('sha256').update(createCanonicalJsonSigningInput(source), 'utf8').digest('base64url');
}

function cursorCodeUnitBounds(scope: CursorScope): Readonly<{ native: number; qualified: number }> {
    // Discovery and transcript cursors carry codec progress. Their whole
    // qualified reply already has a UTF-8 byte budget; a second short-cursor
    // limit must not reject valid progress before that owner measures it.
    // Code units cannot exceed UTF-8 bytes, so this is only an early coarse
    // check. parseAndBoundResult enforces the actual whole-envelope budget.
    const bytes = scope.maxSerializedBytes;
    return { native: bytes, qualified: bytes };
}

function encodeQualifiedCursor(
    nativeCursor: string,
    identity: ContributionIdentity,
    scope: CursorScope,
    tailSource?: AgentExternalSessionSource,
): string | null {
    const bounds = cursorCodeUnitBounds(scope);
    if (parseBoundedString(nativeCursor, bounds.native) === null) {
        if (nativeCursor.length > bounds.native) {
            throw new ExternalSessionsResultAdmissionError('native_cursor_too_large');
        }
        return null;
    }
    const envelope: QualifiedCursorV1 = Object.freeze({
        v: 1,
        p: identity.pluginId,
        a: identity.agentId,
        g: identity.occurrenceId,
        s: scope.sourceDigest ?? sourceDigest(scope.source),
        ...(tailSource ? { t: sourceDigest(tailSource) } : {}),
        m: scope.method,
        r: scope.remoteSessionId ?? null,
        c: nativeCursor,
    });
    const encoded = `${EXTERNAL_SESSION_HOST_CURSOR_PREFIX_V1}${Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url')}`;
    if (encoded.length > bounds.qualified) throw new ExternalSessionsResultAdmissionError('result_byte_budget');
    return encoded;
}

function decodeInputCursor(
    value: unknown,
    identity: ContributionIdentity,
    scope: CursorScope,
): string | null {
    const bounds = cursorCodeUnitBounds(scope);
    const cursor = parseBoundedString(value, bounds.qualified);
    if (cursor === null) return null;
    const prefix = EXTERNAL_SESSION_HOST_CURSOR_PREFIX_V1;
    if (!cursor.startsWith(prefix)) {
        return cursor.length <= bounds.native ? cursor : null;
    }
    try {
        const decoded: unknown = JSON.parse(Buffer.from(cursor.slice(prefix.length), 'base64url').toString('utf8'));
        const record = readStrictRecord(decoded, STRICT_RECORD_QUALIFIED_CURSOR_KEYS);
        const expectedSource = scope.sourceDigest ?? sourceDigest(scope.source);
        if (
            !record
            || record.v !== 1
            || record.p !== identity.pluginId
            || record.a !== identity.agentId
            || record.g !== identity.occurrenceId
            || (record.s !== expectedSource && !(scope.method === 'readAfterTranscript' && record.t === expectedSource))
            || record.m !== scope.method
            || record.r !== (scope.remoteSessionId ?? null)
        ) {
            return null;
        }
        return parseBoundedString(record.c, bounds.native);
    } catch {
        return null;
    }
}

function parseFailure(value: unknown): AgentExternalSessionsResult<never> | null {
    const record = readStrictRecord(value, STRICT_RECORD_FAILURE_KEYS);
    if (!record || record.ok !== false || !isAgentExternalSessionsFailureCode(record.code)) {
        return null;
    }
    const message = record.message;
    const retryable = parseOptionalBoolean(record.retryable);
    if ((message !== undefined && typeof message !== 'string') || retryable === null) return null;
    return Object.freeze({
        ok: false,
        code: record.code as AgentExternalSessionsFailureCode,
        ...(message === undefined ? {} : { message }),
        ...(retryable === undefined ? {} : { retryable }),
    });
}

/** Strict shared reader for a source-resolution value from an Agent leaf. */
function parseAgentExternalSessionsResolveSourceResult(value: unknown): AgentExternalSessionsResolveSourceResult | null {
    const record = readStrictRecord(value, STRICT_RECORD_RESOLVE_SOURCE_KEYS);
    const parsedSource = record ? parseSource(record.source) : null;
    const transcriptMediaReadRoots = record
        ? parseTranscriptMediaReadRoots(record.transcriptMediaReadRoots)
        : null;
    const accountingSource = record?.accountingSource === undefined
        ? undefined
        : AgentExternalSessionAccountingSourceSchema.safeParse(record.accountingSource);
    return parsedSource && transcriptMediaReadRoots !== null && (accountingSource === undefined || accountingSource.success)
        ? Object.freeze({
            source: parsedSource,
            ...(accountingSource?.success ? { accountingSource: accountingSource.data } : {}),
            ...(transcriptMediaReadRoots === undefined ? {} : { transcriptMediaReadRoots }),
        })
        : null;
}

function parseListCandidatesValue(
    value: unknown,
    maxItems: number,
    identity: ContributionIdentity,
    scope: CursorScope,
    includeLogFacts: boolean,
): AgentExternalSessionsListCandidatesResult | null {
    const record = readStrictRecord(value, STRICT_RECORD_LIST_CANDIDATES_KEYS);
    if (!record || !Array.isArray(record.candidates) || record.candidates.length > maxItems) return null;
    const candidates = record.candidates.map(candidate => parseCandidate(candidate, scope.source));
    if (candidates.some((candidate) => candidate === null)) return null;
    const nextCursor = record.nextCursor === null
        ? null
        : typeof record.nextCursor === 'string'
            ? encodeQualifiedCursor(record.nextCursor, identity, scope)
            : null;
    const searchIncomplete = parseOptionalBoolean(record.searchIncomplete);
    const parsedCoverage = record.contentCoverage === undefined ? undefined : ExternalSessionsContentCoverageSchema.safeParse(record.contentCoverage);
    const contentCoverage = parsedCoverage === undefined ? undefined : parsedCoverage.success ? parsedCoverage.data : null;
    if (
        (record.nextCursor !== null && nextCursor === null)
        || searchIncomplete === null
        || contentCoverage === null
    ) return null;
    return Object.freeze({
        candidates: Object.freeze(candidates.flatMap(candidate => {
            if (!candidate) return [];
            if (includeLogFacts || !candidate.logFacts) return [candidate];
            const { logFacts: _logFacts, ...publicCandidate } = candidate;
            return [Object.freeze(publicCandidate)];
        })),
        nextCursor,
        ...(searchIncomplete === undefined ? {} : { searchIncomplete }),
        ...(contentCoverage === undefined ? {} : { contentCoverage }),
    });
}

function parseHydratedCandidatesValue(
    value: unknown,
    selected: readonly AgentExternalSessionCandidate[],
): AgentExternalSessionsHydrateCandidatesResult | null {
    const record = readStrictRecord(value, STRICT_RECORD_CANDIDATES_ONLY_KEYS);
    if (!record || !Array.isArray(record.candidates) || record.candidates.length !== selected.length) return null;
    const candidates: AgentExternalSessionCandidate[] = [];
    for (const [index, original] of selected.entries()) {
        const value: unknown = record.candidates[index];
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
        const candidate = value as StrictRecord;
        if (parseRemoteSessionId(candidate.remoteSessionId) !== original.remoteSessionId) return null;
        const display = parseCandidateDisplay(candidate);
        if (!display) return null;
        candidates.push(Object.freeze({ ...original, ...display }));
    }
    return Object.freeze({ candidates: Object.freeze(candidates) });
}

function parseResolvedIdentityValue(value: unknown): AgentExternalSessionsResolvedIdentity | null {
    const record = readStrictRecord(value, STRICT_RECORD_RESOLVED_IDENTITY_KEYS);
    if (!record) return null;
    const parsedSource = parseSource(record.source);
    const remoteSessionId = parseRemoteSessionId(record.remoteSessionId);
    const linkData = parseLinkData(record.linkData);
    const transcriptMediaReadRoots = parseTranscriptMediaReadRoots(record.transcriptMediaReadRoots);
    return parsedSource && remoteSessionId && linkData && transcriptMediaReadRoots !== null
        ? Object.freeze({
            source: parsedSource,
            remoteSessionId,
            linkData,
            ...(transcriptMediaReadRoots === undefined ? {} : { transcriptMediaReadRoots }),
        })
        : null;
}

function parseTranscriptPageValue(
    value: unknown,
    maxItems: number,
    identity: ContributionIdentity,
    scope: CursorScope,
    projection?: 'terminal',
): AgentExternalSessionsTranscriptPage | null {
    const record = readStrictRecord(value, STRICT_RECORD_TRANSCRIPT_PAGE_KEYS);
    if (!record || !Array.isArray(record.items) || record.items.length > maxItems) {
        throw new ExternalSessionsResultAdmissionError('transcript_page_envelope');
    }
    const readUserText = projection === 'terminal' ? undefined : createCodingSessionInputPromptUserTextReader(identity.agentId);
    const items = record.items.map((item) => {
        if (projection === 'terminal') {
            const observation = ExternalSessionTerminalSourceObservationV1Schema.safeParse(item);
            if (observation.success) return observation.data;
        }
        return parseTranscriptItem(item, readUserText, projection === 'terminal');
    });
    if (items.some((item) => item === null)) throw new ExternalSessionsResultAdmissionError('transcript_page_item');
    const nextCursor = record.nextCursor === null
        ? null
        : typeof record.nextCursor === 'string'
            ? encodeQualifiedCursor(record.nextCursor, identity, scope)
            : null;
    const tailScope = scope.method === 'pageTranscript'
        ? Object.freeze({
            method: 'readAfterTranscript' as const,
            source: scope.source,
            ...(scope.sourceDigest ? { sourceDigest: scope.sourceDigest } : {}),
            maxSerializedBytes: scope.maxSerializedBytes,
            ...(scope.remoteSessionId === undefined ? {} : { remoteSessionId: scope.remoteSessionId }),
        })
        : scope;
    const tailSource = record.tailCursorSource === undefined ? undefined : parseSource(record.tailCursorSource);
    if (tailSource !== undefined && (
        tailSource === null || typeof record.tailCursor !== 'string'
        || Object.entries(scope.source).some(([field, value]) => !sameStrictJsonValue(value, tailSource[field]))
    )) {
        throw new ExternalSessionsResultAdmissionError('transcript_page_continuation');
    }
    const tailCursor = record.tailCursor === undefined || record.tailCursor === null
        ? record.tailCursor
        : typeof record.tailCursor === 'string'
            ? encodeQualifiedCursor(record.tailCursor, identity, tailScope, tailSource)
            : null;
    const hasMore = parseOptionalBoolean(record.hasMore);
    const truncated = parseOptionalBoolean(record.truncated);
    const diagnostics = ExternalSessionProducerReadDiagnosticsSchema.safeParse(record.diagnostics);
    if (!diagnostics.success) throw new ExternalSessionsResultAdmissionError('transcript_page_diagnostics');
    if (
        (record.nextCursor !== null && nextCursor === null)
        || (record.tailCursor !== undefined && record.tailCursor !== null && tailCursor === null)
        || hasMore === null
        || truncated === null
        || (hasMore === true && nextCursor === null)
        || (hasMore === false && nextCursor !== null)
    ) {
        throw new ExternalSessionsResultAdmissionError('transcript_page_continuation');
    }
    return Object.freeze({
        items: Object.freeze(items as (AgentExternalSessionTranscriptItem | AgentExternalSessionTerminalObservation)[]),
        nextCursor,
        ...(tailCursor === undefined ? {} : { tailCursor }),
        ...(hasMore === undefined ? {} : { hasMore }),
        ...(truncated === undefined ? {} : { truncated }),
        ...(diagnostics.data === undefined ? {} : { diagnostics: Object.freeze(diagnostics.data) }),
    });
}

function parseReadAfterTranscriptValue(
    value: unknown,
    maxItems: number,
    inputCursor: string,
    identity: ContributionIdentity,
    scope: CursorScope,
    projection?: 'terminal',
): AgentExternalSessionsReadAfterTranscriptResult | null {
    const discriminator = readStrictRecord(value, STRICT_RECORD_READ_AFTER_ANY_KEYS);
    if (!discriminator || typeof discriminator.outcome !== 'string') return null;
    switch (discriminator.outcome) {
        case 'already_current':
        case 'gap_or_cursor_expired':
        case 'source_replaced':
        case 'source_unavailable': {
            const record = readStrictRecord(value, STRICT_RECORD_OUTCOME_ONLY_KEYS);
            return record ? Object.freeze({ outcome: discriminator.outcome }) : null;
        }
        case 'read_failed': {
            const record = readStrictRecord(value, STRICT_RECORD_READ_FAILED_KEYS);
            if (!record) return null;
            const diagnostics = ExternalSessionProducerReadDiagnosticsSchema.safeParse(record.diagnostics);
            if (!diagnostics.success) return null;
            return Object.freeze({
                outcome: 'read_failed',
                ...(diagnostics.data === undefined ? {} : { diagnostics: Object.freeze(diagnostics.data) }),
            });
        }
        case 'advanced': {
            const record = readStrictRecord(value, STRICT_RECORD_READ_AFTER_ANY_KEYS);
            if (
                !record
                || !Array.isArray(record.items)
                || record.items.length > maxItems
                || typeof record.nextCursor !== 'string'
                || record.nextCursor === inputCursor
                || typeof record.hasMore !== 'boolean'
            ) {
                return null;
            }
            const readUserText = projection === 'terminal' ? undefined : createCodingSessionInputPromptUserTextReader(identity.agentId);
            const items = record.items.map((item) => {
                if (projection === 'terminal') {
                    const observation = ExternalSessionTerminalSourceObservationV1Schema.safeParse(item);
                    if (observation.success) return observation.data;
                }
                return parseTranscriptItem(item, readUserText, projection === 'terminal');
            });
            const nextCursor = encodeQualifiedCursor(record.nextCursor, identity, scope);
            const boundary = ExternalSessionProducerReadAfterBoundarySchema.safeParse(record.boundary);
            const diagnostics = ExternalSessionProducerReadDiagnosticsSchema.safeParse(record.diagnostics);
            if (
                items.some((item) => item === null)
                || nextCursor === null
                || !boundary.success
                || !diagnostics.success
                || (items.length === 0 && !diagnostics.data?.length)
            ) {
                return null;
            }
            return Object.freeze({
                outcome: 'advanced',
                items: Object.freeze(items as (AgentExternalSessionTranscriptItem | AgentExternalSessionTerminalObservation)[]),
                nextCursor,
                boundary: boundary.data,
                hasMore: record.hasMore,
                ...(diagnostics.data === undefined ? {} : { diagnostics: Object.freeze(diagnostics.data) }),
            });
        }
        default:
            return null;
    }
}

/**
 * Sizes an already admitted result through the canonical iterative Protocol byte
 * owner. Recursive serialization would reject valid deep values the strict-JSON
 * contract deliberately admits, so the byte ceiling stays the only bound.
 */
function serializedResultBytes(value: unknown, maxSerializedBytes?: number): number {
    return measureSerializedValidatedStrictPluginJsonUtf8Bytes(
        value,
        'Agent External Sessions result',
        maxSerializedBytes,
    );
}

/**
 * Already-admitted frozen results are plain strict-JSON trees. Measure them
 * through V8's native JSON serializer + well-formed Unicode check, falling
 * back to the iterative Protocol measurer on deep nesting (RangeError) or
 * non-well-formed Unicode so the exact byte and error contract stays intact.
 */
function serializedValidatedResultBytes(value: unknown, maxSerializedBytes?: number): number {
    try {
        const serialized = JSON.stringify(value);
        if (serialized !== undefined && serialized.isWellFormed()) {
            return Buffer.byteLength(serialized, 'utf8');
        }
    } catch (error) {
        if (!(error instanceof RangeError)) throw error;
    }
    return serializedResultBytes(value, maxSerializedBytes);
}

class ExternalSessionsResultAdmissionError extends Error {}

function parseAndBoundResult<T>(
    value: unknown,
    parseValue: (candidate: unknown) => T | null,
    maxSerializedBytes: number | undefined,
): AgentExternalSessionsResult<T> {
    const failure = parseFailure(value);
    if (failure) {
        return maxSerializedBytes === undefined || serializedValidatedResultBytes(failure, maxSerializedBytes) <= maxSerializedBytes
            ? failure
            : agentError('failure_byte_budget');
    }
    const record = readStrictRecord(value, STRICT_RECORD_RESULT_ENVELOPE_KEYS);
    if (!record || record.ok !== true) return agentError('result_envelope');
    let parsedValue: T | null;
    try {
        parsedValue = parseValue(record.value);
    } catch (error) {
        if (error instanceof ExternalSessionsResultAdmissionError) return agentError(error.message);
        throw error;
    }
    if (parsedValue === null) {
        logger.warnLocalFile('[ExternalSessions] operation rejected', { fault: 'result_value' });
        return agentError('result_value');
    }
    const result = Object.freeze({ ok: true as const, value: parsedValue });
    return maxSerializedBytes === undefined || serializedValidatedResultBytes(result, maxSerializedBytes) <= maxSerializedBytes ? result : agentError('result_byte_budget');
}

function readMaxSerializedBytes(value: unknown): number | null {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
        ? value
        : null;
}

function readMaxItems(value: unknown): number | null {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
        ? value
        : null;
}

function isRetryableIsolationNotReady(error: unknown): error is Readonly<{ code: 'agent_isolation_unavailable' }> {
    return isPluginError(error) && error.code === 'agent_isolation_unavailable' && error.retryable === true;
}

function isFilePermissionError(error: unknown): boolean {
    return error instanceof Error && 'code' in error && (error.code === 'EACCES' || error.code === 'EPERM');
}

export type RetainExternalSessionsOperationCleanup = (cleanup: Readonly<{ dispose(): Promise<void> }>) => void;

export type BoundedExternalSessionsOperationResult<T> =
    | Readonly<{ status: 'fulfilled'; value: T }>
    /** `retryable` carries the owner's typed retryable refusal unchanged. */
    | Readonly<{ status: 'rejected'; reason: string; retryable?: true }>
    | Readonly<{ status: 'retired' }>
    | Readonly<{ status: 'cancelled' }>
    | Readonly<{ status: 'timeout' }>;

/** Node timers represent at most signed-32 milliseconds, not the caller's lifetime. */
export function armExternalSessionsDeadline(
    deadlineAtMs: number,
    onDeadline: () => void,
    options: Readonly<{ unref?: true }> = {},
): () => void {
    return armDeadlineTimer(deadlineAtMs, onDeadline, options);
}

/**
 * Runs one leaf operation inside the canonical External Sessions admission
 * boundary. The caller owns any deadline; this owner composes cancellation,
 * and timer cleanup without adding a subordinate cutoff. Source currentness is
 * decided once at admission; an admitted finite operation keeps its codec.
 */
export async function invokeBoundedExternalSessionsOperation<T>(params: Readonly<{
    signal: AbortSignal;
    retirementSignal: AbortSignal;
    isCurrent(): boolean;
    deadlineAtMs?: number;
    operation(signal: AbortSignal, deadlineAtMs: number | undefined, retainCleanup: RetainExternalSessionsOperationCleanup): Promise<T> | T;
}>): Promise<BoundedExternalSessionsOperationResult<T>> {
    if (!params.isCurrent() || params.retirementSignal.aborted) {
        return Object.freeze({ status: 'retired' });
    }
    const callerCancellation = () => getAgentExternalSessionsInvocationFailure({ signal: params.signal })?.code === 'timeout'
        ? 'timeout' as const : 'cancelled' as const;
    if (params.signal.aborted) return Object.freeze({ status: callerCancellation() });

    const nowMs = Date.now();
    const deadlineAtMs = params.deadlineAtMs;
    if (deadlineAtMs !== undefined && deadlineAtMs <= nowMs) return Object.freeze({ status: 'timeout' });

    const operationController = new AbortController();
    let terminal: 'cancelled' | 'timeout' | null = null;
    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
        resolveTerminal = resolve;
    });
    const finish = (reason: 'cancelled' | 'timeout'): void => {
        if (terminal !== null) return;
        terminal = reason;
        operationController.abort(reason);
        resolveTerminal();
    };
    const cancel = () => finish(callerCancellation());
    params.signal.addEventListener('abort', cancel, { once: true });
    if (params.signal.aborted) {
        finish(callerCancellation());
    }
    const cancelDeadline = deadlineAtMs === undefined ? undefined : armExternalSessionsDeadline(deadlineAtMs, () => finish('timeout'));
    const settled = Promise.resolve()
        .then(async () => {
            if (terminal !== null) throw new Error('External Sessions invocation cancelled before leaf admission');
            const cleanups: Array<Readonly<{ dispose(): Promise<void> }>> = [];
            try {
                return await params.operation(operationController.signal, deadlineAtMs, cleanup => { cleanups.push(cleanup); });
            } finally {
                // The leaf's process custody settles before its material lease.
                // Cancellation may already have returned through the race below.
                const retired = await Promise.allSettled(cleanups.reverse().map(async cleanup => await cleanup.dispose()));
                const failedCount = retired.filter(result => result.status === 'rejected').length;
                if (failedCount > 0) logger.warnLocalFile('[ExternalSessions] operation cleanup failed', { failedCount });
            }
        })
        .then(
            (value) => ({ status: 'fulfilled' as const, value }),
            (error: unknown) => {
                // Machine isolation that has not read its policy yet is the
                // isolation owner's typed retryable refusal, not a leaf fault.
                if (isRetryableIsolationNotReady(error)) return { status: 'rejected' as const, reason: error.code, retryable: true as const };
                // Callers get the class of the fault; its system code stays in this log, never its words or paths.
                if (terminal === null) logger.warnLocalFile('[ExternalSessions] operation rejected', {
                    fault: readFaultName(error) });
                return { status: 'rejected' as const,
                    reason: error instanceof TypeError ? 'operation_type_error'
                        : error instanceof RangeError ? 'operation_range_error'
                            : error instanceof SyntaxError ? 'operation_syntax_error'
                                : isFilePermissionError(error) ? 'operation_file_permission_denied' : 'operation_rejected' };
            },
        );
    try {
        const outcome = await Promise.race([
            settled,
            terminalPromise.then(() => ({ status: 'terminal' as const })),
        ]);
        if (params.signal.aborted || terminal === 'cancelled') {
            return Object.freeze({ status: callerCancellation() });
        }
        if (terminal === 'timeout' || outcome.status === 'terminal') {
            return Object.freeze({ status: 'timeout' });
        }
        if (outcome.status === 'rejected') {
            // The source was replaced underneath it: asking again reaches the new one.
            if (!params.isCurrent() || params.retirementSignal.aborted) return Object.freeze({ status: 'retired' });
            return Object.freeze({ status: 'rejected', reason: outcome.reason,
                ...(outcome.retryable ? { retryable: true as const } : {}) });
        }
        return Object.freeze({ status: 'fulfilled', value: outcome.value });
    } finally {
        if (!operationController.signal.aborted) {
            operationController.abort(new Error('Agent External Sessions invocation settled'));
        }
        cancelDeadline?.();
        params.signal.removeEventListener('abort', cancel);
    }
}

const HOST_ACTION_REFUSAL = Symbol('externalSessionHostActionRefusal');

async function invokeBounded<T>(params: Readonly<{
    signal: AbortSignal;
    retirementSignal: AbortSignal;
    isCurrent(): boolean;
    deadlineAtMs?: number;
    operation(signal: AbortSignal, deadlineAtMs: number | undefined, retainCleanup: RetainExternalSessionsOperationCleanup): Promise<unknown> | unknown;
    parse(value: unknown): AgentExternalSessionsResult<T>;
}>): Promise<AgentExternalSessionsResult<T>> {
    const outcome = await invokeBoundedExternalSessionsOperation({
        signal: params.signal,
        retirementSignal: params.retirementSignal,
        isCurrent: params.isCurrent,
        ...(params.deadlineAtMs === undefined
            ? {}
            : { deadlineAtMs: params.deadlineAtMs }),
        async operation(signal, deadlineAtMs, retainCleanup) {
            try {
                return await params.operation(signal, deadlineAtMs, retainCleanup);
            } catch (error) {
                if (!parseActionExecuteFailure(error)) throw error;
                return { [HOST_ACTION_REFUSAL]: error };
            }
        },
    });
    switch (outcome.status) {
        case 'fulfilled':
            if (outcome.value && typeof outcome.value === 'object' && HOST_ACTION_REFUSAL in outcome.value) {
                throw outcome.value[HOST_ACTION_REFUSAL];
            }
            try {
                return params.parse(outcome.value);
            } catch {
                return agentError('result_value');
            }
        case 'rejected':
            return outcome.retryable
                ? Object.freeze({ ok: false, code: 'unavailable', retryable: true, message: `external_sessions_${outcome.reason}` })
                // The one leaf fault a person can repair: this computer may not open the source's files.
                : outcome.reason === 'operation_file_permission_denied'
                    ? Object.freeze({ ok: false, code: 'not_authorized', retryable: false, message: `external_sessions_${outcome.reason}` })
                    : agentError(outcome.reason);
        case 'retired':
            return unavailable();
        case 'cancelled':
            return cancelled();
        case 'timeout':
            return timeout();
    }
}

/** Module-private brand for results already validated and byte-bounded in operation(). */
const PREVALIDATED_BOUNDED_RESULT = Symbol('prevalidatedBoundedResult');
type PrevalidatedBoundedResult<T> = Readonly<{
    [PREVALIDATED_BOUNDED_RESULT]: Extract<AgentExternalSessionsResult<T>, { ok: true }>;
}>;

/** Cursor qualification consumes the caller's reply budget, not the leaf's data. */
async function invokeBoundedQualifiedTranscriptPage<T>(params: Readonly<{
    signal: AbortSignal;
    retirementSignal: AbortSignal;
    isCurrent(): boolean;
    deadlineAtMs?: number;
    maxSerializedBytes: number;
    operation(signal: AbortSignal, deadlineAtMs: number | undefined, producerBytes: number, retainCleanup: RetainExternalSessionsOperationCleanup): Promise<unknown>;
    parseValue(value: unknown): T | null;
}>): Promise<AgentExternalSessionsResult<T>> {
    return await invokeBounded({
        ...params,
        async operation(signal, deadlineAtMs, retainCleanup) {
            let producerBytes = params.maxSerializedBytes;
            while (producerBytes > 0) {
                if (signal.aborted) throw signal.reason;
                const value = await params.operation(signal, deadlineAtMs, producerBytes, retainCleanup);
                const parsed = parseAndBoundResult(value, params.parseValue, undefined);
                // A producer exceeding its admitted budget is invalid. Only
                // host-added qualification bytes may cause a smaller page read.
                const nativeBytes = serializedResultBytes(value, producerBytes);
                if (nativeBytes > producerBytes) return agentError('transcript_page_byte_budget');
                if (!parsed.ok) return parsed;
                const qualifiedBytes = serializedValidatedResultBytes(parsed);
                if (qualifiedBytes <= params.maxSerializedBytes) {
                    return { [PREVALIDATED_BOUNDED_RESULT]: parsed } satisfies PrevalidatedBoundedResult<T>;
                }
                // Re-read the same cursor under the same operation lifetime.
                // This strictly decreases the budget by measured overhead and
                // lets the producer retain every omitted row in its cursor.
                producerBytes = params.maxSerializedBytes - (qualifiedBytes - nativeBytes);
            }
            return agentError('transcript_page_byte_budget');
        },
        parse: (value) => {
            if (value !== null && typeof value === 'object' && PREVALIDATED_BOUNDED_RESULT in value) {
                return (value as PrevalidatedBoundedResult<T>)[PREVALIDATED_BOUNDED_RESULT];
            }
            return parseAndBoundResult(value, params.parseValue, params.maxSerializedBytes);
        },
    });
}

export function createBoundedAgentExternalSessionsContribution(params: Readonly<{
    contribution: AgentExternalSessionsContribution;
    identity: ContributionIdentity;
    isCurrent(): boolean;
    retirementSignal: AbortSignal;
    managedEndpointRead?: AgentExternalSessionsManagedEndpointReadHost;
    managedEndpointReadUsesConnectedAccount?: boolean;
    managedEndpointDelete?: AgentLocalHistoryManagedEndpointDeleteHost;
    /**
     * The caller owns construction of the generic Agent invocation service.
     * This wrapper owns only its admission, currentness, cancellation, and
     * result bounds before passing that service to a contribution callback.
     */
    createInvocationExec(signal: AbortSignal, retainCleanup: RetainExternalSessionsOperationCleanup): Promise<ExecService>;
    createTranscriptMediaService?(signal: AbortSignal): Pick<SessionMediaService, 'publishToolResultMedia'> | null;
    readAccountSettings?(signal: AbortSignal): Promise<Readonly<Record<string, unknown>> | null>;

}>): BoundedAgentExternalSessionsContribution {
    const invocationLogger: NonNullable<AgentExternalSessionsInvocation['logger']> = Object.freeze({
        debug: (message, fields) => logger.debug(message, fields),
    });
    const bindManagedEndpointRead = async (
        source: AgentExternalSessionSource,
        signal: AbortSignal,
        retainCleanup: RetainExternalSessionsOperationCleanup,
    ): Promise<AgentExternalSessionsManagedEndpointRead> =>
        await bindAgentExternalSessionsManagedEndpointRead({
            identity: params.identity,
            source,
            signal,
            isCurrent: params.isCurrent,
            retirementSignal: params.retirementSignal,
            host: params.managedEndpointRead,
            retainCleanup,
            connectedAccount: params.managedEndpointReadUsesConnectedAccount,
        });
    const bindInvocationContext = async (
        source: AgentExternalSessionSource,
        signal: AbortSignal,
        maxSerializedBytes: number | undefined,
        retainCleanup: RetainExternalSessionsOperationCleanup,
    ) => {
        const managedEndpointRead = await bindManagedEndpointRead(source, signal, retainCleanup);
        signal.throwIfAborted();
        const exec = await params.createInvocationExec(signal, retainCleanup);
        signal.throwIfAborted();
        const ripgrep: AgentExternalSessionsRipgrep = Object.freeze({
            async run(request) {
                const operationSignal = request.signal
                    ? AbortSignal.any([signal, request.signal])
                    : signal;
                operationSignal.throwIfAborted();
                // An empty source file set must not turn into a cwd-wide scan.
                if (request.paths.length === 0) return { exitCode: 1, stdout: '', stderr: '' };
                const result = await runPackagedRipgrep([...request.args], {
                    paths: request.paths,
                    signal: operationSignal,
                    maxStdoutBytes: maxSerializedBytes,
                    maxStderrBytes: maxSerializedBytes,
                    terminateOnStdoutLimit: true,
                });
                operationSignal.throwIfAborted();
                return Object.freeze(result);
            },
        });
        return Object.freeze({ managedEndpointRead, exec, ripgrep, logger: invocationLogger });
    };
    const supportsTranscriptMedia = typeof params.contribution.materializeTranscriptMedia === 'function'
        && typeof params.createTranscriptMediaService === 'function';
    const hydrateCandidates = params.contribution.hydrateCandidates;
    const supportsCandidateHydration = typeof hydrateCandidates === 'function';
    const nativeHistory = params.contribution.localHistory;
    const validHistory = nativeHistory
        && (nativeHistory.storage === 'files' || nativeHistory.storage === 'database')
        && typeof nativeHistory.describeLogs === 'function';
    type HistoryRequest = WithoutHostStampedInvocationServices<Parameters<AgentLocalHistoryContribution['describeLogs']>[0]>;
    const historyOperation = async <T>(
        request: Omit<HistoryRequest, 'candidates' | 'includeCompanions'>,
        operation: (context: AgentExternalSessionsInvocation & { source: AgentExternalSessionSource }) => unknown,
        parseValue: (value: unknown) => T | null,
    ): Promise<AgentExternalSessionsResult<T>> => {
        const source = parseSource(request.source);
        const maxSerializedBytes = request.maxSerializedBytes === undefined ? undefined : readMaxSerializedBytes(request.maxSerializedBytes);
        if (!source || maxSerializedBytes === null) return invalidRequest();
        return await invokeBounded({
            signal: request.signal, retirementSignal: params.retirementSignal, isCurrent: params.isCurrent,
            deadlineAtMs: request.deadlineAtMs,
            operation: async (signal, deadlineAtMs, retainCleanup) => {
                const invocation = await bindInvocationContext(source, signal, maxSerializedBytes, retainCleanup);
                return await operation({ source, signal, deadlineAtMs, maxSerializedBytes, ...invocation });
            },
            parse: value => parseAndBoundResult(value, parseValue, maxSerializedBytes),
        });
    };
    const parseSchema = <T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }) =>
        (value: unknown): T | null => {
            const result = schema.safeParse(value);
            return result.success ? result.data : null;
        };
    const retentionResult = nativeHistory?.retention && z.strictObject({
        ...AgentLocalHistoryRetentionV1Schema.shape,
        watchPaths: z.optional(z.array(z.string().check(z.refine(isCanonicalAbsoluteObservationFilePath)))),
    });
    const withAccountSettings = (context: AgentExternalSessionsInvocation & { source: AgentExternalSessionSource }) => ({
        ...context,
        ...(params.readAccountSettings && { readAccountSettings: () => params.readAccountSettings!(context.signal) }),
    });
    const readIdentity = (value: HistoryRequest['candidates'][number]) => {
        const remoteSessionId = parseRemoteSessionId(value.remoteSessionId);
        const linkData = value.linkData === undefined ? undefined : parseLinkData(value.linkData);
        if (!remoteSessionId || linkData === null) return null;
        return { remoteSessionId, ...(linkData === undefined ? {} : { linkData }) };
    };
    const historyRemoval = nativeHistory?.storage === 'database' && nativeHistory.remove && params.managedEndpointDelete
        ? async (request: Parameters<NonNullable<BoundedAgentLocalHistoryContribution['remove']>>[0]) => {
            const identity = readIdentity(request);
            if (!identity) return invalidRequest();
            return await historyOperation(request, async context => {
                const remove = await bindAgentExternalSessionsManagedEndpointRead({
                    identity: params.identity,
                    source: context.source,
                    signal: context.signal,
                    isCurrent: params.isCurrent,
                    retirementSignal: params.retirementSignal,
                    host: params.managedEndpointDelete,
                    maxResponseBytes: context.maxSerializedBytes,
                });
                return await nativeHistory.remove!({ ...context, ...identity, managedEndpointDelete: remove });
            }, parseSchema(HISTORY_REMOVED_SCHEMA));
        } : undefined;
    const storageForSource = (source: AgentExternalSessionSource) =>
        nativeHistory?.storageForSource ? nativeHistory.storageForSource(source) : nativeHistory?.storage ?? null;
    const logs = HISTORY_LOGS_SCHEMA;
    const keepResult = HISTORY_KEEP_RESULT_SCHEMA;
    const localHistory: BoundedAgentLocalHistoryContribution | undefined = validHistory ? {
        storage: nativeHistory.storage,
        storageForSource,
        async describeLogs(request) {
            const storage = storageForSource(request.source);
            if (storage !== 'files' && storage !== 'database') return invalidRequest();
            const candidates: HistoryRequest['candidates'][number][] = [];
            for (const candidate of request.candidates) {
                const identity = readIdentity(candidate);
                if (!identity || candidate.paths?.some(path => !isFilesystemPathAbsolute(path))) return invalidRequest();
                candidates.push({ ...identity, ...(candidate.paths === undefined ? {} : { paths: candidate.paths }) });
            }
            if (request.includeCompanions !== undefined && request.includeCompanions !== false) return invalidRequest();
            return await historyOperation(request, context => nativeHistory.describeLogs({
                ...context, candidates,
                ...(request.includeCompanions === false ? { includeCompanions: false as const } : {}),
            }), value => {
                const parsed = logs.safeParse(value);
                if (!parsed.success || parsed.data.logs.length !== candidates.length) return null;
                const expected = new Set(candidates.map(candidate => candidate.remoteSessionId));
                for (const log of parsed.data.logs) {
                    if (!expected.delete(log.remoteSessionId)
                        || (storage === 'database' && log.paths !== null)
                        || (storage === 'files' && log.exists && !log.paths?.length)) return null;
                }
                return expected.size === 0 ? parsed.data : null;
            });
        },
        ...(nativeHistory.resolveRoots && {
            resolveRoots: (request: Parameters<NonNullable<BoundedAgentLocalHistoryContribution['resolveRoots']>>[0]) =>
                historyOperation(request, context => nativeHistory.resolveRoots!(context), parseSchema(HISTORY_ROOTS_SCHEMA)),
        }),
        ...(nativeHistory.findCandidates && {
            async findCandidates(request: Parameters<NonNullable<BoundedAgentLocalHistoryContribution['findCandidates']>>[0]) {
                const paths = HISTORY_ABSOLUTE_PATHS_SCHEMA.safeParse(request.paths);
                if (!paths.success) return invalidRequest();
                return await historyOperation(request, context => nativeHistory.findCandidates!({ ...context, paths: paths.data }), value => {
                    const record = readStrictRecord(value, STRICT_RECORD_CANDIDATES_ONLY_KEYS);
                    if (!record || !Array.isArray(record.candidates)) return null;
                    const candidates: AgentExternalSessionCandidate[] = [];
                    for (const rawCandidate of record.candidates) {
                        const candidate = parseCandidate(rawCandidate, request.source);
                        if (!candidate) return null;
                        candidates.push(candidate);
                    }
                    return { candidates };
                });
            },
        }),
        ...(nativeHistory.retention && {
            retention: {
                read: (request: Parameters<NonNullable<BoundedAgentLocalHistoryContribution['retention']>['read']>[0]) =>
                    historyOperation(request, context => nativeHistory.retention!.read(withAccountSettings(context)), parseSchema(retentionResult!)),
                write: (request: Parameters<NonNullable<BoundedAgentLocalHistoryContribution['retention']>['write']>[0]) =>
                    historyOperation(request, context => nativeHistory.retention!.write({
                        ...withAccountSettings(context), days: request.days,
                        ...(request.expectedCurrentDays === undefined ? {} : { expectedCurrentDays: request.expectedCurrentDays }),
                    }), parseSchema(LocalHistoryRetentionSetResultV1Schema)),
            },
        }),
        ...(nativeHistory.keep && {
            async keep(request: Parameters<NonNullable<BoundedAgentLocalHistoryContribution['keep']>>[0]) {
                const identity = readIdentity(request);
                if (!identity) return invalidRequest();
                return await historyOperation(request, context => nativeHistory.keep!({ ...context, ...identity }), parseSchema(keepResult));
            },
        }),
        ...(historyRemoval && { remove: historyRemoval }),
    } : undefined;
    const resolveNativeImportSource = params.contribution.resolveNativeImportSource;
    const wrap = Object.freeze({
        ...(resolveNativeImportSource && {
            async resolveNativeImportSource(request: Parameters<NonNullable<BoundedAgentExternalSessionsContribution['resolveNativeImportSource']>>[0]) {
                const identity = readIdentity(request);
                if (!identity || !identity.linkData) return invalidRequest();
                const { remoteSessionId, linkData } = identity;
                return await historyOperation(request, context => resolveNativeImportSource.call(params.contribution, {
                    ...context,
                    remoteSessionId,
                    linkData,
                }), candidate => {
                    if (candidate === null || typeof candidate !== 'object') return null;
                    const path = Reflect.get(candidate, 'path');
                    const resultId = Reflect.get(candidate, 'remoteSessionId');
                    return typeof path === 'string' && isCanonicalAbsoluteObservationFilePath(path) && resultId === remoteSessionId
                        ? Object.freeze({ path, remoteSessionId: identity.remoteSessionId })
                        : null;
                });
            },
        }),
        ...(localHistory && { localHistory }),
        supportsTranscriptMedia,
        async materializeTranscriptMedia(request) {
            const operation = params.contribution.materializeTranscriptMedia;
            if (!supportsTranscriptMedia || !operation) return unavailable();
            const source = parseSource(request.source);
            const remoteSessionId = parseRemoteSessionId(request.remoteSessionId);
            const itemId = parseTranscriptItemId(request.itemId);
            const sourceMessageId = parseTranscriptItemId(request.sourceMessageId);
            const toolCallId = parseTranscriptItemId(request.toolCallId);
            const maxSerializedBytes = readMaxSerializedBytes(request.maxSerializedBytes ?? EXTERNAL_SESSIONS_INVOCATION_POLICY.readAfterTranscript.maxSerializedBytes);
            if (!source || !remoteSessionId || !itemId || !sourceMessageId || !toolCallId || maxSerializedBytes === null) return invalidRequest();
            const scope = { source, remoteSessionId, maxSerializedBytes };
            const cursor = decodeInputCursor(request.cursor, params.identity, { ...scope, method: 'readAfterTranscript' })
                ?? decodeInputCursor(request.cursor, params.identity, { ...scope, method: 'pageTranscript' });
            if (cursor === null) return invalidRequest();
            return await invokeBounded({
                signal: request.signal, retirementSignal: params.retirementSignal, isCurrent: params.isCurrent,
                deadlineAtMs: request.deadlineAtMs,
                operation: async (signal, deadlineAtMs, retainCleanup) => {
                    const media = params.createTranscriptMediaService?.(signal);
                    if (!media?.publishToolResultMedia) return unavailable();
                    const invocation = await bindInvocationContext(source, signal, maxSerializedBytes, retainCleanup);
                    return await operation.call(params.contribution, { source, remoteSessionId, itemId, sourceMessageId, toolCallId, cursor,
                        signal, deadlineAtMs, maxSerializedBytes, ...invocation, media });
                },
                parse: value => parseAndBoundResult(value, candidate => {
                    const record = readStrictRecord(candidate, STRICT_RECORD_STATUS_ONLY_KEYS);
                    return record?.status === 'published' ? { status: 'published' as const } : null;
                }, maxSerializedBytes),
            });
        },
        supportsAccounting: typeof params.contribution.readAccounting === 'function',
        async readAccounting(request) {
            const operation = params.contribution.readAccounting;
            if (!operation) return Object.freeze({ ok: false as const, code: 'unsupported' as const });
            const parsedSource = parseSource(request.source);
            const maxSerializedBytes = request.maxSerializedBytes === undefined ? undefined : readMaxSerializedBytes(request.maxSerializedBytes);
            // Accounting cursors are durable source frontiers, rather than the
            // generation-qualified transcript pagination cursors. Currentness
            // gates admission; restarting the daemon preserves this frontier.
            if (!parsedSource || maxSerializedBytes === null || (request.cursor !== undefined && (typeof request.cursor !== 'string' || request.cursor.length === 0))) return invalidRequest();
            const changes = request.changedNativeSessionIds === undefined ? undefined
                : AgentExternalSessionAccountingChangedNativeSessionIdsSchema.safeParse(request.changedNativeSessionIds);
            if (changes && !changes.success) return invalidRequest();
            const changedFiles = Array.isArray(request.changedFiles) && request.changedFiles.every(isCanonicalAbsoluteObservationFilePath)
                ? request.changedFiles : undefined;
            return await invokeBounded({
                signal: request.signal,
                retirementSignal: params.retirementSignal,
                isCurrent: params.isCurrent,
                deadlineAtMs: request.deadlineAtMs,
                operation: async (signal, deadlineAtMs, retainCleanup) => {
                    const invocation = await bindInvocationContext(parsedSource, signal, maxSerializedBytes, retainCleanup);
                    return await operation.call(params.contribution, {
                        source: parsedSource,
                        ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
                        ...(changes?.success ? { changedNativeSessionIds: changes.data } : {}),
                        ...(changes?.success && request.changedNativeInferences ? { changedNativeInferences: request.changedNativeInferences } : {}),
                        ...(changedFiles ? { changedFiles } : {}),
                        signal, deadlineAtMs, maxSerializedBytes, ...invocation,
                    });
                },
                parse: (value) => parseAndBoundResult(value, (candidate) => {
                    const result = AgentExternalSessionsReadAccountingResultSchema.safeParse(candidate);
                    return result.success ? result.data : null;
                }, maxSerializedBytes),
            });
        },
        async resolveSource(request) {
            const parsedSource = parseSource(request.source);
            const maxSerializedBytes = request.maxSerializedBytes === undefined ? undefined : readMaxSerializedBytes(request.maxSerializedBytes);
            if (!parsedSource || maxSerializedBytes === null
                || (request.includeAccountingSource !== undefined && typeof request.includeAccountingSource !== 'boolean')
                || (request.localHistory !== undefined && request.localHistory !== true)) return invalidRequest();
            return await invokeBounded({
                signal: request.signal,
                retirementSignal: params.retirementSignal,
                isCurrent: params.isCurrent,
                deadlineAtMs: request.deadlineAtMs,
                operation: async (signal, deadlineAtMs, retainCleanup) => {
                    const invocation = await bindInvocationContext(
                        parsedSource,
                        signal,
                        maxSerializedBytes,
                        retainCleanup,
                    );
                    return await params.contribution.resolveSource({
                        ...(request.recordedNativeSource ? { recordedNativeSource: true as const } : {}),
                        source: parsedSource,
                        ...(request.includeAccountingSource === undefined ? {} : { includeAccountingSource: request.includeAccountingSource }),
                        ...(request.localHistory ? { localHistory: true as const } : {}),
                        signal,
                        deadlineAtMs,
                        maxSerializedBytes,
                        ...invocation,
                    });
                },
                parse: (value) => parseAndBoundResult(value, parseAgentExternalSessionsResolveSourceResult, maxSerializedBytes),
            });
        },
        async listCandidates(request) {
            const parsedSource = parseSource(request.source);
            const maxItems = readMaxItems(request.maxItems);
            const maxSerializedBytes = readMaxSerializedBytes(request.maxSerializedBytes);
            const searchTerm = ExternalSessionsCandidatesSearchTermSchema.safeParse(
                request.searchTerm === '' ? undefined : request.searchTerm,
            );
            const scope = parsedSource && maxSerializedBytes !== null
                ? Object.freeze({
                    method: 'listCandidates' as const,
                    source: parsedSource,
                    sourceDigest: sourceDigest(parsedSource),
                    maxSerializedBytes,
                })
                : null;
            const cursor = request.cursor === undefined || !scope
                ? request.cursor
                : decodeInputCursor(request.cursor, params.identity, scope);
            if (
                !parsedSource
                || maxItems === null
                || maxSerializedBytes === null
                || !searchTerm.success
                || (request.searchMode !== undefined && request.searchMode !== 'fast' && request.searchMode !== 'full')
                || (request.searchTarget !== undefined && request.searchTarget !== 'metadata' && request.searchTarget !== 'content')
                || (request.updatedAfterMs !== undefined && (!Number.isSafeInteger(request.updatedAfterMs) || request.updatedAfterMs < 0))
                || (request.includeTitles !== undefined && typeof request.includeTitles !== 'boolean')
                || (request.logFacts !== undefined && request.logFacts !== true)
                || (request.includeThreads !== undefined && typeof request.includeThreads !== 'boolean')
                || (request.cursor !== undefined && cursor === null)
                || !scope
            ) {
                return invalidRequest();
            }
            return await invokeBounded({
                signal: request.signal,
                retirementSignal: params.retirementSignal,
                isCurrent: params.isCurrent,
                deadlineAtMs: request.deadlineAtMs,
                operation: async (signal, deadlineAtMs, retainCleanup) => {
                    const invocation = await bindInvocationContext(
                        parsedSource,
                        signal,
                        maxSerializedBytes,
                        retainCleanup,
                    );
                    return await runWithSessionInputPromptUserTextReader(
                        createCodingSessionInputPromptUserTextReader(params.identity.agentId),
                        () => params.contribution.listCandidates({
                        source: parsedSource,
                        signal,
                        deadlineAtMs,
                        maxSerializedBytes,
                        ...invocation,
                        maxItems,
                        ...(request.scanDeadlineAtMs === undefined ? {} : { scanDeadlineAtMs: request.scanDeadlineAtMs }),
                        ...(typeof cursor === 'string' ? { cursor } : {}),
                        ...(request.searchTerm === undefined ? {} : { searchTerm: searchTerm.data ?? '' }),
                        ...(request.searchMode === undefined ? {} : { searchMode: request.searchMode }),
                        ...(request.searchTarget === undefined ? {} : { searchTarget: request.searchTarget }),
                        ...(request.updatedAfterMs === undefined ? {} : { updatedAfterMs: request.updatedAfterMs }),
                        ...(request.includeTitles === undefined ? {} : { includeTitles: request.includeTitles }),
                        ...(request.logFacts === undefined ? {} : { logFacts: request.logFacts }),
                        ...(request.includeThreads === undefined ? {} : { includeThreads: request.includeThreads }),
                        ...(request.readCandidateIndexState === undefined
                            ? {}
                            : {
                                readCandidateIndexState: (candidate) => {
                                    if (
                                        signal.aborted
                                    ) return undefined;
                                    return request.readCandidateIndexState?.(candidate);
                                },
                            }),
                    }));
                },
                parse: (value) => parseAndBoundResult(
                    value,
                    (candidate) => parseListCandidatesValue(candidate, maxItems, params.identity, scope, request.logFacts === true),
                    maxSerializedBytes,
                ),
            });
        },
        supportsCandidateHydration,
        async hydrateCandidates(request) {
            if (!supportsCandidateHydration || !hydrateCandidates) {
                return Object.freeze({ ok: false as const, code: 'unsupported' as const });
            }
            const source = parseSource(request.source);
            const maxSerializedBytes = readMaxSerializedBytes(request.maxSerializedBytes);
            if (!source || maxSerializedBytes === null || !Array.isArray(request.candidates)
                || request.candidates.length > EXTERNAL_SESSIONS_CANDIDATE_PAGE_MAX_ITEMS) return invalidRequest();
            const candidates: AgentExternalSessionCandidate[] = [];
            for (const value of request.candidates) {
                const candidate = parseCandidate(value, source);
                if (!candidate) return invalidRequest();
                candidates.push(candidate);
            }
            if (serializedValidatedResultBytes({ candidates }, maxSerializedBytes) > maxSerializedBytes) return invalidRequest();
            return await invokeBounded({
                signal: request.signal,
                retirementSignal: params.retirementSignal,
                isCurrent: params.isCurrent,
                deadlineAtMs: request.deadlineAtMs,
                operation: async (signal, deadlineAtMs, retainCleanup) => {
                    const invocation = await bindInvocationContext(source, signal, maxSerializedBytes, retainCleanup);
                    return await hydrateCandidates.call(params.contribution, {
                        source, candidates: Object.freeze(candidates), signal, deadlineAtMs,
                        maxSerializedBytes, ...invocation,
                    });
                },
                parse: value => parseAndBoundResult(value,
                    candidate => parseHydratedCandidatesValue(candidate, candidates), maxSerializedBytes),
            });
        },
        async resolveLinkIdentity(request) {
            const parsedSource = parseSource(request.source);
            const remoteSessionId = parseRemoteSessionId(request.remoteSessionId);
            const linkData = request.linkData === undefined ? undefined : parseLinkData(request.linkData);
            const maxSerializedBytes = request.maxSerializedBytes === undefined ? undefined : readMaxSerializedBytes(request.maxSerializedBytes);
            if (!parsedSource || !remoteSessionId || linkData === null || maxSerializedBytes === null) return invalidRequest();
            return await invokeBounded({
                signal: request.signal,
                retirementSignal: params.retirementSignal,
                isCurrent: params.isCurrent,
                deadlineAtMs: request.deadlineAtMs,
                operation: async (signal, deadlineAtMs, retainCleanup) => {
                    const invocation = await bindInvocationContext(
                        parsedSource,
                        signal,
                        maxSerializedBytes,
                        retainCleanup,
                    );
                    return await params.contribution.resolveLinkIdentity({
                        ...(request.recordedNativeSource ? { recordedNativeSource: true as const } : {}),
                        source: parsedSource,
                        remoteSessionId,
                        ...(linkData === undefined ? {} : { linkData }),
                        signal,
                        deadlineAtMs,
                        maxSerializedBytes,
                        ...invocation,
                    });
                },
                parse: (value) => parseAndBoundResult(value, parseResolvedIdentityValue, maxSerializedBytes),
            });
        },
        async resolveLinkedIdentity(request) {
            const parsedSource = parseSource(request.source);
            const remoteSessionId = parseRemoteSessionId(request.remoteSessionId);
            const linkData = parseLinkData(request.linkData);
            const maxSerializedBytes = request.maxSerializedBytes === undefined ? undefined : readMaxSerializedBytes(request.maxSerializedBytes);
            if (!parsedSource || !remoteSessionId || !linkData || maxSerializedBytes === null) return invalidRequest();
            return await invokeBounded({
                signal: request.signal,
                retirementSignal: params.retirementSignal,
                isCurrent: params.isCurrent,
                deadlineAtMs: request.deadlineAtMs,
                operation: async (signal, deadlineAtMs, retainCleanup) => {
                    const invocation = await bindInvocationContext(
                        parsedSource,
                        signal,
                        maxSerializedBytes,
                        retainCleanup,
                    );
                    return await params.contribution.resolveLinkedIdentity({
                        ...(request.recordedNativeSource ? { recordedNativeSource: true as const } : {}),
                        source: parsedSource,
                        remoteSessionId,
                        linkData,
                        signal,
                        deadlineAtMs,
                        maxSerializedBytes,
                        ...invocation,
                    });
                },
                parse: (value) => parseAndBoundResult(value, parseResolvedIdentityValue, maxSerializedBytes),
            });
        },
        async pageTranscript(request) {
            if (request.projection !== undefined && request.projection !== 'terminal') return invalidRequest();
            const parsedSource = parseSource(request.source);
            const remoteSessionId = parseRemoteSessionId(request.remoteSessionId);
            const sourceItemId = request.sourceItemId === undefined ? undefined : parseTranscriptItemId(request.sourceItemId);
            const maxItems = readMaxItems(request.maxItems);
            const maxSerializedBytes = readMaxSerializedBytes(request.maxSerializedBytes);
            const scope = parsedSource && remoteSessionId && maxSerializedBytes !== null
                ? Object.freeze({
                    method: 'pageTranscript' as const,
                    source: parsedSource,
                    sourceDigest: sourceDigest(parsedSource),
                    remoteSessionId,
                    maxSerializedBytes,
                })
                : null;
            const cursor = request.cursor === undefined || !scope
                ? request.cursor
                : decodeInputCursor(request.cursor, params.identity, scope);
            if (
                !parsedSource
                || !remoteSessionId
                || sourceItemId === null
                || maxItems === null
                || maxSerializedBytes === null
                || (request.direction !== 'older' && request.direction !== 'newer')
                || (request.cursor !== undefined && cursor === null)
                || !scope
            ) {
                return invalidRequest();
            }
            let boundInvocation: ReturnType<typeof bindInvocationContext> | undefined;
            return await invokeBoundedQualifiedTranscriptPage({
                signal: request.signal,
                retirementSignal: params.retirementSignal,
                isCurrent: params.isCurrent,
                deadlineAtMs: request.deadlineAtMs,
                maxSerializedBytes,
                operation: async (signal, deadlineAtMs, producerBytes, retainCleanup) => {
                    const invocation = await (boundInvocation ??= bindInvocationContext(
                        parsedSource,
                        signal,
                        maxSerializedBytes,
                        retainCleanup,
                    ));
                    return await params.contribution.pageTranscript({
                        ...(request.recordedNativeSource ? { recordedNativeSource: true as const } : {}),
                        ...(request.projection ? { projection: request.projection } : {}),
                        ...(request.projection === 'terminal' && supportsTranscriptMedia ? { transcriptMediaAvailable: true as const } : {}),
                        ...(request.observation ? { observation: request.observation } : {}),
                        source: parsedSource,
                        remoteSessionId,
                        ...(sourceItemId === undefined ? {} : { sourceItemId }),
                        direction: request.direction,
                        signal,
                        deadlineAtMs,
                        maxSerializedBytes: producerBytes,
                        ...invocation,
                        maxItems,
                        ...(typeof cursor === 'string' ? { cursor } : {}),
                    });
                },
                parseValue: (candidate) => parseTranscriptPageValue(candidate, maxItems, params.identity, scope, request.projection),
            });
        },
        async readAfterTranscript(request) {
            if (request.projection !== undefined && request.projection !== 'terminal') return invalidRequest();
            const parsedSource = parseSource(request.source);
            const remoteSessionId = parseRemoteSessionId(request.remoteSessionId);
            const maxItems = readMaxItems(request.maxItems);
            const maxSerializedBytes = readMaxSerializedBytes(request.maxSerializedBytes);
            const scope = parsedSource && remoteSessionId && maxSerializedBytes !== null
                ? Object.freeze({
                    method: 'readAfterTranscript' as const,
                    source: parsedSource,
                    sourceDigest: sourceDigest(parsedSource),
                    remoteSessionId,
                    maxSerializedBytes,
                })
                : null;
            const cursor = scope ? decodeInputCursor(request.cursor, params.identity, scope) : null;
            if (!parsedSource || !remoteSessionId || maxItems === null || maxSerializedBytes === null || cursor === null || !scope) {
                return invalidRequest();
            }
            let boundInvocation: ReturnType<typeof bindInvocationContext> | undefined;
            return await invokeBoundedQualifiedTranscriptPage({
                signal: request.signal,
                retirementSignal: params.retirementSignal,
                isCurrent: params.isCurrent,
                deadlineAtMs: request.deadlineAtMs,
                maxSerializedBytes,
                operation: async (signal, deadlineAtMs, producerBytes, retainCleanup) => {
                    const invocation = await (boundInvocation ??= bindInvocationContext(
                        parsedSource,
                        signal,
                        maxSerializedBytes,
                        retainCleanup,
                    ));
                    return await params.contribution.readAfterTranscript({
                        ...(request.recordedNativeSource ? { recordedNativeSource: true as const } : {}),
                        ...(request.projection ? { projection: request.projection } : {}),
                        ...(request.projection === 'terminal' && supportsTranscriptMedia ? { transcriptMediaAvailable: true as const } : {}),
                        ...(request.observation ? { observation: request.observation } : {}),
                        source: parsedSource,
                        remoteSessionId,
                        cursor,
                        signal,
                        deadlineAtMs,
                        maxSerializedBytes: producerBytes,
                        ...invocation,
                        maxItems,
                    });
                },
                parseValue: (candidate) => parseReadAfterTranscriptValue(
                    candidate,
                    maxItems,
                    cursor,
                    params.identity,
                    scope,
                    request.projection,
                ),
            });
        },
    } satisfies BoundedAgentExternalSessionsContribution);
    return wrap;
}
