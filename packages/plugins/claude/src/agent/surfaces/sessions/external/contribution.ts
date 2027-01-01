import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type {
    AgentExternalSessionCandidate,
    AgentExternalSessionLinkData,
    AgentExternalSessionLinkDataValue,
    AgentExternalSessionSource,
    AgentExternalSessionTranscriptItem,
    AgentExternalSessionTerminalObservation,
    AgentExternalSessionsContribution,
    AgentExternalSessionsFailureCode,
    AgentExternalSessionsInvocation,
    AgentLocalHistoryContribution,
    AgentExternalSessionsReadAfterTranscriptResult,
    AgentExternalSessionsResult,
    AgentExternalSessionsTranscriptPage,
} from '@happier-dev/plugin-sdk/sessions/external';
import {
    createAgentExternalSessionsProducerOverflowFailure,
    createExternalSessionCandidateArrayByteCounter,
    getAgentExternalSessionsInvocationFailure as invocationFailure,
} from '@happier-dev/plugin-sdk/sessions/external';

import { CLAUDE_ASSISTANT_USAGE_SOURCE } from '../../../usage/buildAssistantObservation.js';
import { CLAUDE_SDK_RESULT_USAGE_SOURCE } from '../../../usage/buildSdkResultObservation.js';
import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';
import { discoverAgentAccountingJsonlSource } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { ClaudeBrowseProjectsLookupError, inspectClaudeProjectsRoot, isSafeClaudeJsonlPathSegment, listAuthorizedClaudeProjectIds, lookupClaudeJsonlSessionFileWithStats, readClaudeProjectTranscriptPath, resolveClaudeJsonlSessionFile, resolveClaudeLogCompanionPath } from './files.js';
import { resolveClaudeManagedConfigDir } from '../../../environment.js';
import {
    projectClaudeExternalSessionSource,
    validateClaudeExternalSessionSource,
    type ClaudeExternalSessionSource,
    resolveClaudeConfigDir,
} from './source.js';
import type {
    pageClaudeExternalSessionTranscript as pageClaudeJsonlExternalSessionTranscript,
} from './transcript.js';

function ok<T>(value: T): AgentExternalSessionsResult<T> {
    return { ok: true, value };
}

function failed(
    code: AgentExternalSessionsFailureCode,
    message: string,
    retryable?: boolean,
): AgentExternalSessionsResult<never> {
    return {
        ok: false,
        code,
        message,
        ...(typeof retryable === 'boolean' ? { retryable } : {}),
    };
}

function readOptionalString(value: AgentExternalSessionLinkDataValue | undefined): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function toPublicClaudeSource(params: Readonly<{
    source: AgentExternalSessionSource;
    validatedSource: ClaudeExternalSessionSource;
    projectId?: string | null;
}>): AgentExternalSessionSource {
    const configDir = params.validatedSource.kind === 'claudeConfig'
        ? readOptionalString(params.validatedSource.configDir as AgentExternalSessionLinkDataValue | undefined)
        : null;
    const sourceProjectId = params.validatedSource.kind === 'claudeConfig'
        ? readOptionalString(params.validatedSource.projectId as AgentExternalSessionLinkDataValue | undefined)
        : null;
    const projectId = params.projectId === undefined ? sourceProjectId : params.projectId;
    return {
        kind: 'claudeConfig',
        ...(configDir ? { configDir } : {}),
        ...(projectId ? { projectId } : {}),
    };
}

function validateSource(params: Readonly<{
    source: AgentExternalSessionSource;
    env: NodeJS.ProcessEnv;
}>): AgentExternalSessionsResult<Readonly<{
    legacySource: ClaudeExternalSessionSource;
    publicSource: AgentExternalSessionSource;
}>> {
    const legacySource = projectClaudeExternalSessionSource(params.source);
    if (!legacySource) {
        return failed('source_invalid', 'external_sessions_source_kind_mismatch');
    }
    const validation = validateClaudeExternalSessionSource({
        source: legacySource,
        env: params.env,
    });
    if (!validation.ok) {
        return failed('source_invalid', 'external_sessions_source_validation');
    }
    return ok({
        legacySource: validation.source,
        publicSource: toPublicClaudeSource({
            source: params.source,
            validatedSource: validation.source,
        }),
    });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function isLinkDataValue(
    value: unknown,
    ancestors: Set<object>,
): value is AgentExternalSessionLinkDataValue {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value !== 'object') return false;
    if (ancestors.has(value)) return false;
    if (!Array.isArray(value) && (!isPlainObject(value) || Reflect.ownKeys(value).some((key) => typeof key !== 'string'))) {
        return false;
    }
    ancestors.add(value);
    try {
        if (Array.isArray(value)) {
            for (let index = 0; index < value.length; index += 1) {
                if (!isLinkDataValue(value[index], ancestors)) return false;
            }
            return true;
        }
        for (const entry of Object.values(value)) {
            if (!isLinkDataValue(entry, ancestors)) return false;
        }
        return true;
    } finally {
        ancestors.delete(value);
    }
}

function isLinkData(value: unknown): value is AgentExternalSessionLinkData {
    if (!isPlainObject(value) || Reflect.ownKeys(value).some((key) => typeof key !== 'string')) {
        return false;
    }
    const ancestors = new Set<object>([value]);
    for (const entry of Object.values(value)) {
        if (!isLinkDataValue(entry, ancestors)) return false;
    }
    return true;
}

function isTerminalObservation(
    item: AgentExternalSessionTranscriptItem | AgentExternalSessionTerminalObservation,
): item is AgentExternalSessionTerminalObservation {
    return item.raw.role === 'source_observation';
}

function mapTranscriptItem(
    item: Awaited<ReturnType<typeof pageClaudeJsonlExternalSessionTranscript>>['items'][number],
): AgentExternalSessionTranscriptItem | AgentExternalSessionTerminalObservation | null {
    if (!isLinkData(item.raw)) return null;
    if (isTerminalObservation(item)) {
        return { id: item.id, createdAtMs: item.createdAtMs, raw: item.raw };
    }
    return {
        id: item.id,
        createdAtMs: item.createdAtMs,
        ...('localId' in item && item.localId !== undefined ? { localId: item.localId } : {}),
        ...('messageRole' in item && item.messageRole !== undefined ? { messageRole: item.messageRole } : {}),
        ...('toolResultMedia' in item && item.toolResultMedia !== undefined ? { toolResultMedia: item.toolResultMedia } : {}),
        ...('userProjection' in item && item.userProjection !== undefined ? { userProjection: item.userProjection } : {}),
        raw: item.raw,
    };
}

type ClaudeRawTranscriptPage = Readonly<{
    items: readonly ClaudeRawTranscriptItem[];
    nextCursor: string | null;
    tailCursor?: string | null;
    hasMore?: boolean;
    truncated?: boolean;
    diagnostics?: AgentExternalSessionsTranscriptPage['diagnostics'];
}>;

type ClaudeRawReadAfterPage = ClaudeRawTranscriptPage & Readonly<{
    readAfterOutcome?: 'already_current' | 'gap_or_cursor_expired' | 'source_replaced' | 'source_unavailable';
    diagnostics?: readonly Readonly<{
        code: string;
        severity: 'benign' | 'required';
        count: number;
        positions: readonly number[];
    }>[];
}>;

function mapCandidate(candidate: Readonly<{
    remoteSessionId: string;
    title?: string | null;
    cwd?: string;
    messageCount?: number;
    updatedAtMs: number;
    createdAtMs?: number;
    archived?: boolean;
    details?: unknown;
    candidateIndexState?: AgentExternalSessionCandidate['candidateIndexState'];
    match?: AgentExternalSessionCandidate['match'];
    logFacts?: AgentExternalSessionCandidate['logFacts'];
}>, source: AgentExternalSessionSource): AgentExternalSessionCandidate {
    const details = isPlainObject(candidate.details) ? candidate.details : null;
    const projectId = typeof details?.projectId === 'string' ? details.projectId : null;
    return {
        remoteSessionId: candidate.remoteSessionId,
        ...(candidate.title ? { title: candidate.title } : {}),
        ...(candidate.cwd ? { cwd: candidate.cwd } : {}),
        ...(candidate.messageCount !== undefined ? { messageCount: candidate.messageCount } : {}),
        updatedAtMs: candidate.updatedAtMs,
        ...(candidate.createdAtMs !== undefined ? { createdAtMs: candidate.createdAtMs } : {}),
        ...(candidate.archived !== undefined ? { archived: candidate.archived } : {}),
        ...(candidate.match ? { match: candidate.match } : {}),
        ...(candidate.logFacts ? { logFacts: candidate.logFacts } : {}),
        ...(projectId ? { linkData: { projectId }, resolvedSource: { ...source, projectId } } : {}),
        ...(candidate.candidateIndexState === undefined
            ? {}
            : { candidateIndexState: candidate.candidateIndexState }),
    };
}

type ClaudeRawTranscriptItem = Awaited<ReturnType<typeof pageClaudeJsonlExternalSessionTranscript>>['items'][number];
type MappedClaudeTranscriptItem = AgentExternalSessionTranscriptItem | AgentExternalSessionTerminalObservation;
type MeasuredClaudeTranscriptItem = Readonly<{
    mapped: MappedClaudeTranscriptItem;
    bytes: number;
}>;

function createTranscriptItemMeasurer() {
    const cache = new WeakMap<ClaudeRawTranscriptItem, MeasuredClaudeTranscriptItem | null>();
    let trackedItems: readonly ClaudeRawTranscriptItem[] | undefined;
    let trackedCount = 0;
    let trackedBytes = 0;
    let trackedInvalid = false;

    const measure = (item: ClaudeRawTranscriptItem): MeasuredClaudeTranscriptItem | null => {
        const cached = cache.get(item);
        if (cached !== undefined) return cached;
        const mapped = mapTranscriptItem(item);
        const entry = mapped === null ? null : { mapped, bytes: serializedByteLength(mapped) };
        cache.set(item, entry);
        return entry;
    };

    const measureArray = (
        items: readonly ClaudeRawTranscriptItem[],
        proposedItems: readonly ClaudeRawTranscriptItem[] = [],
    ): Readonly<{ valid: true; totalItemBytes: number; count: number }> | Readonly<{ valid: false }> => {
        if (trackedItems !== items || items.length < trackedCount) {
            trackedItems = items;
            trackedCount = 0;
            trackedBytes = 0;
            trackedInvalid = false;
        }
        while (trackedCount < items.length) {
            if (!trackedInvalid) {
                const measured = measure(items[trackedCount]!);
                if (measured === null) {
                    trackedInvalid = true;
                } else {
                    trackedBytes += measured.bytes;
                }
            }
            trackedCount += 1;
        }
        if (trackedInvalid) return { valid: false };
        let proposedBytes = 0;
        for (let index = 0; index < proposedItems.length; index += 1) {
            const measured = measure(proposedItems[index]!);
            if (measured === null) return { valid: false };
            proposedBytes += measured.bytes;
        }
        const count = trackedCount + proposedItems.length;
        const separatorBytes = count > 1 ? count - 1 : 0;
        return { valid: true, totalItemBytes: trackedBytes + proposedBytes + separatorBytes, count };
    };

    const mapCachedItems = (
        items: readonly ClaudeRawTranscriptItem[],
    ): readonly MappedClaudeTranscriptItem[] | null => {
        const mapped: MappedClaudeTranscriptItem[] = [];
        for (let index = 0; index < items.length; index += 1) {
            const measured = measure(items[index]!);
            if (measured === null) return null;
            mapped.push(measured.mapped);
        }
        return mapped;
    };

    return { measureArray, mapCachedItems };
}

function serializedByteLength(value: unknown): number {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function readProjectId(linkData: AgentExternalSessionLinkData | undefined): string | null {
    const projectId = readOptionalString(linkData?.projectId);
    return projectId && isSafeClaudeJsonlPathSegment(projectId) ? projectId : null;
}

const CLAUDE_LOCAL_HISTORY_IO_CONCURRENCY = 8;

function mapLocalHistoryLookupFailure(
    code: string,
): AgentExternalSessionsResult<null> {
    if (code === 'transcript_missing') return ok(null);
    if (code === 'invalid_session_id') return failed('invalid_request', 'local_history_invalid_session_id');
    if (code === 'permission_denied') return failed('not_authorized', 'local_history_log_permission_denied');
    return failed('source_invalid', 'local_history_log_unavailable');
}

async function lookupLocalHistoryLog(
    request: Readonly<{ remoteSessionId: string; linkData?: AgentExternalSessionLinkData }>,
    source: ClaudeExternalSessionSource,
    env: NodeJS.ProcessEnv,
    signal: AbortSignal,
    shared?: Readonly<{
        authorizedProjectsRoot?: Readonly<{ projectsRoot: string }>;
        cachedProjectIds?: readonly string[];
    }>,
) {
    const projectId = readProjectId(request.linkData);
    if ((request.linkData?.projectId !== undefined && !projectId) || (source.projectId && projectId && source.projectId !== projectId)) {
        return failed('invalid_request', 'local_history_invalid_project');
    }
    const log = await lookupClaudeJsonlSessionFileWithStats({
        source: projectId ? { ...source, projectId } : source,
        env,
        signal,
        remoteSessionId: request.remoteSessionId,
        ...(shared?.authorizedProjectsRoot ? { authorizedProjectsRoot: shared.authorizedProjectsRoot } : {}),
        ...(shared?.cachedProjectIds ? { cachedProjectIds: shared.cachedProjectIds } : {}),
    });
    if ('filePath' in log) return ok(log);
    return mapLocalHistoryLookupFailure(log.code);
}

function missingPath(error: unknown): boolean {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

async function readLocalHistoryPathStats(path: string) {
    return await lstat(path).catch(error => {
        if (missingPath(error)) return null;
        throw error;
    });
}

async function readLocalHistoryCompanions(filePath: string, remoteSessionId: string) {
    const companion = resolveClaudeLogCompanionPath(filePath, remoteSessionId);
    const companionStats = await readLocalHistoryPathStats(companion);
    if (!companionStats?.isDirectory()) return { paths: [filePath], subagentTranscripts: 0 };

    const subagents = join(companion, 'subagents');
    const subagentStats = await readLocalHistoryPathStats(subagents);
    const entries = subagentStats?.isDirectory() ? await readdir(subagents, { withFileTypes: true }).catch(error => {
        if (missingPath(error)) return [];
        throw error;
    }) : [];
    return {
        paths: [filePath, companion],
        subagentTranscripts: entries.filter(entry => entry.isFile() && entry.name.endsWith('.jsonl')).length,
    };
}

function createClaudeLocalHistory(readEnv: () => NodeJS.ProcessEnv): AgentLocalHistoryContribution {
    const retention = {
        async read(request) {
            const stopped = invocationFailure(request);
            if (stopped) return stopped;
            const env = readEnv();
            const source = validateSource({ source: request.source, env });
            if (!source.ok) return source;
            const { readClaudeLocalHistoryRetention } = await import('../../../settings/sessionRetention.js');
            const accountSettings = await request.readAccountSettings?.().catch(() => null);
            const value = await readClaudeLocalHistoryRetention({
                configDir: resolveClaudeConfigDir({ source: source.value.legacySource, env }),
                systemDir: resolveClaudeManagedConfigDir(process.platform, env),
                accountSettings,
            });
            return invocationFailure(request) ?? ok(value);
        },
        async write(request) {
            const stopped = invocationFailure(request);
            if (stopped) return stopped;
            const env = readEnv();
            const source = validateSource({ source: request.source, env });
            if (!source.ok) return source;
            const { writeClaudeLocalHistoryRetention } = await import('../../../settings/sessionRetention.js');
            const accountSettings = await request.readAccountSettings?.().catch(() => null);
            const beforeWrite = invocationFailure(request);
            if (beforeWrite) return beforeWrite;
            const result = await writeClaudeLocalHistoryRetention({
                configDir: resolveClaudeConfigDir({ source: source.value.legacySource, env }),
                systemDir: resolveClaudeManagedConfigDir(process.platform, env),
                accountSettings,
                days: request.days,
                expectedCurrentDays: request.expectedCurrentDays,
                signal: request.signal,
            });
            return result.ok ? result : invocationFailure(request) ?? result;
        },
    } satisfies NonNullable<AgentLocalHistoryContribution['retention']>;
    return {
        storage: 'files',
        retention,
        async resolveRoots(request) {
            const stopped = invocationFailure(request);
            if (stopped) return stopped;
            const env = readEnv();
            const source = validateSource({ source: request.source, env });
            if (!source.ok) return source;
            try {
                const root = await inspectClaudeProjectsRoot({
                    configDir: resolveClaudeConfigDir({ source: source.value.legacySource, env }), signal: request.signal,
                });
                return invocationFailure(request) ?? ('projectsRoot' in root
                    ? ok({ roots: [root.projectsRoot] })
                    : root.code === 'transcript_missing' ? ok({ roots: [] })
                        : failed('source_invalid', 'local_history_root_unavailable'));
            } catch {
                return invocationFailure(request) ?? failed('source_invalid', 'local_history_root_unavailable');
            }
        },
        async findCandidates(request) {
            const stopped = invocationFailure(request);
            if (stopped) return stopped;
            const env = readEnv();
            const validation = validateSource({ source: request.source, env });
            if (!validation.ok) return validation;
            const source = validation.value.legacySource;
            try {
                const root = await inspectClaudeProjectsRoot({ configDir: resolveClaudeConfigDir({ source, env }), signal: request.signal });
                if ('code' in root) return root.code === 'transcript_missing' ? ok({ candidates: [] })
                    : failed('source_invalid', 'local_history_root_unavailable');
                const projectStatsCache = new Map<string, ReturnType<typeof readLocalHistoryPathStats>>();
                const readCachedProjectStats = (projectPath: string) => {
                    let pending = projectStatsCache.get(projectPath);
                    if (!pending) {
                        pending = readLocalHistoryPathStats(projectPath);
                        projectStatsCache.set(projectPath, pending);
                    }
                    return pending;
                };
                const shared = { authorizedProjectsRoot: root };
                const pathOutcomes = await mapWithConcurrency(
                    request.paths,
                    CLAUDE_LOCAL_HISTORY_IO_CONCURRENCY,
                    async (path): Promise<AgentExternalSessionsResult<Readonly<{ key: string; candidate: AgentExternalSessionCandidate }> | null>> => {
                        request.signal.throwIfAborted();
                        const transcript = readClaudeProjectTranscriptPath(root.projectsRoot, path);
                        if (!transcript) return ok(null);
                        const [projectId, leaf, ...descendant] = transcript;
                        if (source.projectId && source.projectId !== projectId) return ok(null);
                        const projectPath = join(root.projectsRoot, projectId);
                        if (!(await readCachedProjectStats(projectPath))?.isDirectory()) return ok(null);
                        const leafStats = await readLocalHistoryPathStats(join(projectPath, leaf));
                        const primary = descendant.length === 0 && leaf.endsWith('.jsonl') && leafStats?.isFile();
                        if (!primary && !leafStats?.isDirectory()) return ok(null);
                        const remoteSessionId = primary ? leaf.slice(0, -'.jsonl'.length) : leaf;
                        if (!isSafeClaudeJsonlPathSegment(remoteSessionId)) return ok(null);
                        const key = `${projectId}\0${remoteSessionId}`;
                        const log = await lookupLocalHistoryLog({ remoteSessionId, linkData: { projectId } }, source, env, request.signal, shared);
                        if (!log.ok) return log;
                        if (!log.value) return ok(null);
                        const { filePath, stats } = log.value;
                        const companion = resolveClaudeLogCompanionPath(filePath, remoteSessionId);
                        if (!primary && descendant.length > 0) {
                            const physicalPath = await realpath(path).catch(error => {
                                if (missingPath(error)) return null;
                                throw error;
                            });
                            if (!physicalPath || relative(path, physicalPath) !== ''
                                || !isCanonicalAbsolutePathInsideRoot(companion, physicalPath)) return ok(null);
                        }
                        return ok({
                            key,
                            candidate: {
                                remoteSessionId,
                                linkData: { projectId },
                                resolvedSource: { ...validation.value.publicSource, projectId },
                                updatedAtMs: Math.trunc(stats.mtimeMs),
                                logFacts: { primaryPath: filePath, sizeBytes: stats.size, relatedPaths: [companion] },
                            },
                        });
                    },
                    { signal: request.signal },
                );
                const candidates = new Map<string, AgentExternalSessionCandidate>();
                for (const outcome of pathOutcomes) {
                    if (!outcome.ok) return outcome;
                    if (!outcome.value || candidates.has(outcome.value.key)) continue;
                    candidates.set(outcome.value.key, outcome.value.candidate);
                }
                return invocationFailure(request) ?? ok({ candidates: [...candidates.values()] });
            } catch {
                return invocationFailure(request) ?? failed('agent_error', 'local_history_log_description_failed');
            }
        },
        async describeLogs(request) {
            const stopped = invocationFailure(request);
            if (stopped) return stopped;
            const env = readEnv();
            const source = validateSource({ source: request.source, env });
            if (!source.ok) return source;
            try {
                if (request.candidates.length === 0) {
                    return invocationFailure(request) ?? ok({ logs: [] });
                }
                const legacySource = source.value.legacySource;
                let needsProjectListing = false;
                for (const candidate of request.candidates) {
                    const projectId = readProjectId(candidate.linkData);
                    if ((candidate.linkData?.projectId !== undefined && !projectId)
                        || (legacySource.projectId && projectId && legacySource.projectId !== projectId)) {
                        return failed('invalid_request', 'local_history_invalid_project');
                    }
                    if (!projectId && !legacySource.projectId) {
                        needsProjectListing = true;
                    }
                }
                const root = await inspectClaudeProjectsRoot({
                    configDir: resolveClaudeConfigDir({ source: legacySource, env }),
                    signal: request.signal,
                });
                if ('code' in root) {
                    const rootFailure = mapLocalHistoryLookupFailure(root.code);
                    if (!rootFailure.ok) return rootFailure;
                    // Still validate session IDs for exact parity with per-candidate lookup
                    for (const candidate of request.candidates) {
                        const check = await lookupLocalHistoryLog(candidate, legacySource, env, request.signal);
                        if (!check.ok) return check;
                    }
                    return invocationFailure(request) ?? ok({
                        logs: request.candidates.map(({ remoteSessionId }) => ({
                            remoteSessionId, exists: false, sizeBytes: null, subagentTranscripts: null, paths: null, mtimeMs: null,
                        })),
                    });
                }
                let cachedProjectIds: readonly string[] | undefined;
                if (needsProjectListing) {
                    const listed = await listAuthorizedClaudeProjectIds({
                        projectsRoot: root.projectsRoot,
                        signal: request.signal,
                    });
                    if ('code' in listed) {
                        const listFailure = mapLocalHistoryLookupFailure(listed.code);
                        if (!listFailure.ok) return listFailure;
                        cachedProjectIds = [];
                    } else {
                        cachedProjectIds = listed;
                    }
                }
                const shared = { authorizedProjectsRoot: root, ...(cachedProjectIds ? { cachedProjectIds } : {}) };
                const outcomes = await mapWithConcurrency(
                    request.candidates,
                    CLAUDE_LOCAL_HISTORY_IO_CONCURRENCY,
                    async (candidate) => {
                        const log = await lookupLocalHistoryLog(candidate, legacySource, env, request.signal, shared);
                        if (!log.ok) return log;
                        const { remoteSessionId } = candidate;
                        if (!log.value) {
                            return ok({ remoteSessionId, exists: false, sizeBytes: null, subagentTranscripts: null, paths: null, mtimeMs: null });
                        }
                        const { filePath, stats } = log.value;
                        const companions = request.includeCompanions === false
                            ? { paths: [filePath], subagentTranscripts: null }
                            : await readLocalHistoryCompanions(filePath, remoteSessionId);
                        return ok({ remoteSessionId, exists: true, sizeBytes: stats.size, mtimeMs: stats.mtimeMs, ...companions });
                    },
                    { signal: request.signal },
                );
                const logs = [];
                for (const outcome of outcomes) {
                    if (!outcome.ok) return outcome;
                    logs.push(outcome.value);
                }
                return invocationFailure(request) ?? ok({ logs });
            } catch {
                return invocationFailure(request) ?? failed('agent_error', 'local_history_log_description_failed');
            }
        },
        async keep(request) {
            const stopped = invocationFailure(request);
            if (stopped) return stopped;
            const env = readEnv();
            const source = validateSource({ source: request.source, env });
            if (!source.ok) return source;
            try {
                const log = await lookupLocalHistoryLog(request, source.value.legacySource, env, request.signal);
                if (!log.ok) return log;
                if (!log.value) return failed('candidate_not_found', 'local_history_log_missing');
                const { filePath, stats, projectId } = log.value;
                const file = await open(filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0));
                try {
                    const current = await file.stat();
                    if (!current.isFile() || current.dev !== stats.dev || current.ino !== stats.ino
                        || current.size !== stats.size || current.mtimeMs !== stats.mtimeMs || current.ctimeMs !== stats.ctimeMs) {
                        return failed('source_invalid', 'local_history_log_changed');
                    }
                    const beforeTouch = invocationFailure(request);
                    if (beforeTouch) return beforeTouch;
                    await file.utimes(current.atimeMs / 1000, Date.now() / 1000);
                    return ok({
                        activityMs: current.mtimeMs,
                        touchedMtimeMs: (await file.stat()).mtimeMs,
                        linkData: { projectId },
                    });
                } finally {
                    await file.close();
                }
            } catch (error) {
                return invocationFailure(request) ?? (missingPath(error)
                    ? failed('candidate_not_found', 'local_history_log_missing')
                    : failed('agent_error', 'local_history_log_touch_failed'));
            }
        },
    };
}

export function createClaudeExternalSessionsContribution(params: Readonly<{
    env?: NodeJS.ProcessEnv;
}> = {}): AgentExternalSessionsContribution {
    const readEnv = () => params.env ?? process.env;

    return Object.freeze({
        localHistory: createClaudeLocalHistory(readEnv),
        async materializeTranscriptMedia(request) {
            const stopped = invocationFailure(request);
            if (stopped) return stopped;
            const env = readEnv();
            const validation = validateSource({ source: request.source, env });
            if (!validation.ok) return validation;
            let transcript: typeof import('./transcript.js') | undefined;
            try {
                transcript = await import('./transcript.js');
                const beforeRead = invocationFailure(request);
                if (beforeRead) return beforeRead;
                await transcript.materializeClaudeExternalSessionTranscriptMedia({
                    ...request, source: validation.value.legacySource, env,
                    providerSessionId: request.remoteSessionId, maxBytes: request.maxSerializedBytes,
                });
                const after = invocationFailure(request);
                return after ?? ok({ status: 'published' as const });
            } catch (error) {
                const after = invocationFailure(request);
                if (after) return after;
                if (transcript && error instanceof transcript.ClaudeTranscriptInvalidCursorError) {
                    return failed('invalid_request', 'external_sessions_transcript_cursor_invalid');
                }
                return failed('agent_error', 'external_sessions_transcript_media_failed', true);
            }
        },
        async readAccounting(request) {
            const stopped = invocationFailure(request);
            if (stopped) return stopped;
            const env = readEnv();
            const validation = validateSource({ source: request.source, env });
            if (!validation.ok) return validation;
            const { readClaudeNativeAccounting } = await import('../../../usage/nativeAccounting.js');
            return invocationFailure(request) ?? readClaudeNativeAccounting(request, validation.value.legacySource, env);
        },
        async resolveSource(request) {
            const stopped = invocationFailure(request);
            if (stopped) return stopped;
            const validation = validateSource({ source: request.source, env: readEnv() });
            if (!validation.ok) return validation;
            if (request.includeAccountingSource === false) return ok({ source: validation.value.publicSource });
            const rootPath = resolveClaudeConfigDir({ source: validation.value.legacySource, env: readEnv() });
            const inventory = await discoverAgentAccountingJsonlSource([join(rootPath, 'projects')], request.signal);
            return ok({ source: validation.value.publicSource, accountingSource: {
                accountingSources: [CLAUDE_ASSISTANT_USAGE_SOURCE, CLAUDE_SDK_RESULT_USAGE_SOURCE],
                discoveredFileCount: inventory.files.length,
                rootPath, rootField: 'configDir', resourceKey: `claude:accounting:${createHash('sha256').update(rootPath).digest('base64url')}`,
                changeObservation: 'watch_file_changes' as const,
                watchFileChanges: { files: [...inventory.files], topologyDirectories: [...inventory.topologyDirectories] },
            } });
        },

        async hydrateCandidates(request) {
            const stopped = invocationFailure(request);
            if (stopped) return stopped;
            const env = readEnv();
            const validation = validateSource({ source: request.source, env });
            if (!validation.ok) return validation;
            const { legacySource } = validation.value;
            const unnamed = (candidate: AgentExternalSessionCandidate) => candidate.title === undefined && candidate.cwd === undefined;
            // A browsed page already names its rows. Only inventory rows, listed without opening a log, are read here.
            if (!request.candidates.some(unnamed)) return ok({ candidates: request.candidates });
            try {
                const root = await inspectClaudeProjectsRoot({
                    configDir: resolveClaudeConfigDir({ source: legacySource, env }), signal: request.signal,
                });
                if ('code' in root) return invocationFailure(request) ?? ok({ candidates: request.candidates });
                const { readClaudeJsonlSessionTitleWithIndex } = await import('./metadata.js');
                const candidates = await mapWithConcurrency(request.candidates, CLAUDE_LOCAL_HISTORY_IO_CONCURRENCY, async candidate => {
                    if (!unnamed(candidate)) return candidate;
                    const log = await lookupLocalHistoryLog(candidate, legacySource, env, request.signal, { authorizedProjectsRoot: root });
                    if (!log.ok || !log.value) return candidate;
                    const names = await readClaudeJsonlSessionTitleWithIndex({
                        filePath: log.value.filePath, remoteSessionId: candidate.remoteSessionId,
                    }).catch(() => null);
                    return { ...candidate, ...(names?.title ? { title: names.title } : {}), ...(names?.cwd ? { cwd: names.cwd } : {}) };
                }, { signal: request.signal });
                const result = invocationFailure(request) ?? ok({ candidates });
                return serializedByteLength(result) <= request.maxSerializedBytes ? result
                    : createAgentExternalSessionsProducerOverflowFailure('Claude session names exceed the result byte budget.');
            } catch {
                return invocationFailure(request) ?? failed('agent_error', 'Claude session names could not be read.', true);
            }
        },

        async listCandidates(request) {
            const stopped = invocationFailure(request);
            if (stopped) return stopped;
            if (!Number.isFinite(request.maxItems) || request.maxItems < 1) {
                return failed('invalid_request', 'Claude external-session candidate limit must be positive.');
            }
            if (request.logFacts && (request.searchTerm?.trim() || request.searchTarget === 'content')) {
                return failed('invalid_request', 'local_history_inventory_search_unsupported');
            }
            const env = readEnv();
            const validation = validateSource({ source: request.source, env });
            if (!validation.ok) return validation;
            let reader: typeof import('./candidates.js') | undefined;
            try {
                reader = await import('./candidates.js');
                const beforeRead = invocationFailure(request);
                if (beforeRead) return beforeRead;
                const mapListedCandidate = (candidate: import('./candidates.js').ClaudeExternalSessionCandidate) =>
                    mapCandidate(candidate, validation.value.publicSource);
                const countCandidateBytes = createExternalSessionCandidateArrayByteCounter(
                    (candidate: import('./candidates.js').ClaudeExternalSessionCandidate) => serializedByteLength(mapListedCandidate(candidate)),
                );
                const listed = await reader.listClaudeExternalSessionCandidates({
                    source: validation.value.legacySource,
                    env,
                    cursor: request.cursor,
                    limit: request.maxItems,
                    searchTerm: request.searchTerm,
                    searchMode: request.searchMode,
                    searchTarget: request.searchTarget,
                    updatedAfterMs: request.updatedAfterMs,
                    includeTitles: request.includeTitles,
                    logFacts: request.logFacts,
                    ripgrep: request.ripgrep,
                    logger: request.logger,
                    signal: request.signal,
                    deadlineAtMs: request.searchTarget === 'content'
                        ? request.scanDeadlineAtMs ?? request.deadlineAtMs
                        : request.deadlineAtMs,
                    ...(request.readCandidateIndexState
                        ? {
                            readCandidateIndexState: (candidate) => (
                                request.readCandidateIndexState?.({
                                    remoteSessionId: candidate.remoteSessionId,
                                    linkData: { projectId: candidate.projectId },
                                })
                            ),
                        }
                        : {}),
                    resultBudget: {
                        fits(candidates, nextCursor, searchIncomplete, proposedCandidate) {
                            const envelopeBytes = serializedByteLength(ok({
                                candidates: [],
                                nextCursor,
                                ...(searchIncomplete !== undefined ? { searchIncomplete } : {}),
                                // The complete envelope is one byte larger
                                // than partial, so either real page fits.
                                ...(request.searchTarget === 'content' ? { contentCoverage: 'complete' } : {}),
                            }));
                            return envelopeBytes + countCandidateBytes(candidates, proposedCandidate) <= request.maxSerializedBytes;
                        },
                    },
                });
                const after = invocationFailure(request);
                if (after) return after;
                return ok({
                    candidates: listed.candidates.map(mapListedCandidate),
                    nextCursor: listed.nextCursor,
                    ...(listed.searchIncomplete !== undefined ? { searchIncomplete: listed.searchIncomplete } : {}),
                    ...(listed.contentCoverage !== undefined ? { contentCoverage: listed.contentCoverage } : {}),
                });
            } catch (error) {
                const after = invocationFailure(request);
                if (after) return after;
                if (isPluginError(error) && error.code === 'JSONL_RECORD_TOO_LARGE') return failed('agent_error', error.message, false);
                if (error instanceof ClaudeBrowseProjectsLookupError && error.failure.code === 'permission_denied') {
                    return failed('not_authorized', error.message);
                }
                if (reader && error instanceof reader.ClaudeCandidateResultBudgetTooSmallError) {
                    return createAgentExternalSessionsProducerOverflowFailure(error.message);
                }
                if (reader && error instanceof reader.ClaudeCandidateInvalidCursorError) {
                    return failed('invalid_request', error.message);
                }
                if (reader && error instanceof reader.ClaudeCandidateSourceChangedError) {
                    return failed('source_invalid', error.message, true);
                }
                return failed(
                    'agent_error',
                    error instanceof Error ? error.message : 'Claude external-session listing failed.',
                    true,
                );
            }
        },

        async resolveLinkIdentity(request) {
            const stopped = invocationFailure(request);
            if (stopped) return stopped;
            const env = readEnv();
            const validation = validateSource({ source: request.source, env });
            if (!validation.ok) return validation;
            const requestedProjectId = readProjectId(request.linkData)
                ?? readProjectId({ projectId: request.source.projectId });
            const source = toPublicClaudeSource({
                source: validation.value.publicSource,
                validatedSource: validation.value.legacySource,
                projectId: requestedProjectId,
            });
            const legacySource = projectClaudeExternalSessionSource(source);
            if (!legacySource) return failed('source_invalid', 'external_sessions_source_kind_mismatch');
            try {
                const resolved = await resolveClaudeJsonlSessionFile({
                    source: legacySource,
                    env,
                    remoteSessionId: request.remoteSessionId,
                    signal: request.signal,
                });
                const after = invocationFailure(request);
                if (after) return after;
                if (!resolved || (requestedProjectId && resolved.projectId !== requestedProjectId)) {
                    return failed('candidate_not_found', 'Claude external-session candidate was not found.');
                }
                return ok({
                    source: toPublicClaudeSource({
                        source: validation.value.publicSource,
                        validatedSource: validation.value.legacySource,
                        projectId: resolved.projectId,
                    }),
                    remoteSessionId: request.remoteSessionId,
                    linkData: { projectId: resolved.projectId },
                });
            } catch (error) {
                const after = invocationFailure(request);
                if (after) return after;
                return failed(
                    'agent_error',
                    error instanceof Error ? error.message : 'Claude external-session identity resolution failed.',
                    true,
                );
            }
        },

        resolveLinkedIdentity(request) {
            const stopped = invocationFailure(request);
            if (stopped) return stopped;
            const validation = validateSource({ source: request.source, env: readEnv() });
            if (!validation.ok) return validation;
            const projectId = readProjectId(request.linkData);
            if (!projectId) {
                return failed('invalid_request', 'Claude linked identity requires a valid projectId.');
            }
            return ok({
                source: toPublicClaudeSource({
                    source: validation.value.publicSource,
                    validatedSource: validation.value.legacySource,
                    projectId,
                }),
                remoteSessionId: request.remoteSessionId,
                linkData: { projectId },
            });
        },

        async resolveNativeImportSource(request) {
            const stopped = invocationFailure(request);
            if (stopped) return stopped;
            const env = readEnv();
            const source = validateSource({ source: request.source, env });
            if (!source.ok) return source;
            // Linked Claude history owns one project. An unqualified Local History
            // lookup can intentionally fall back to another project with the same ID.
            if (!readProjectId(request.linkData)) return failed('invalid_request', 'local_history_invalid_project');
            try {
                const log = await lookupLocalHistoryLog(request, source.value.legacySource, env, request.signal);
                const after = invocationFailure(request);
                if (after) return after;
                if (!log.ok) return log;
                if (!log.value) return failed('candidate_not_found', 'local_history_log_missing');
                return ok({ path: log.value.filePath, remoteSessionId: request.remoteSessionId });
            } catch {
                return invocationFailure(request) ?? failed('agent_error', 'local_history_log_description_failed');
            }
        },

        async pageTranscript(request) {
            const stopped = invocationFailure(request);
            if (stopped) return stopped;
            if (!Number.isFinite(request.maxItems) || request.maxItems < 1) {
                return failed('invalid_request', 'Claude external-session transcript limit must be positive.');
            }
            const env = readEnv();
            const validation = validateSource({ source: request.source, env });
            if (!validation.ok) return validation;
            let transcript: typeof import('./transcript.js') | undefined;
            try {
                transcript = await import('./transcript.js');
                const beforeRead = invocationFailure(request);
                if (beforeRead) return beforeRead;
                const { readClaudeTranscriptTailProject } = transcript;
                const itemMeasurer = createTranscriptItemMeasurer();
                const buildPageEnvelope = (
                    page: ClaudeRawTranscriptPage,
                    items: readonly MappedClaudeTranscriptItem[],
                ): AgentExternalSessionsResult<AgentExternalSessionsTranscriptPage> => {
                    const value: AgentExternalSessionsTranscriptPage = {
                        items,
                        nextCursor: page.nextCursor,
                        ...(page.tailCursor !== undefined ? { tailCursor: page.tailCursor } : {}),
                        ...(page.hasMore !== undefined ? { hasMore: page.hasMore } : {}),
                        ...(page.truncated !== undefined ? { truncated: page.truncated } : {}),
                        ...(page.diagnostics !== undefined ? { diagnostics: page.diagnostics } : {}),
                    };
                    if (!page.tailCursor || validation.value.publicSource.projectId) return ok(value);
                    const projectId = readClaudeTranscriptTailProject(page.tailCursor);
                    if (!projectId) return ok(value);
                    return ok({ ...value, tailCursorSource: { ...validation.value.publicSource, projectId } });
                };
                const fitsPage = (
                    candidate: ClaudeRawTranscriptPage,
                    proposedItems: readonly ClaudeRawTranscriptItem[] = [],
                ): boolean => {
                    const measured = itemMeasurer.measureArray(candidate.items, proposedItems);
                    if (!measured.valid) return false;
                    return serializedByteLength(buildPageEnvelope(candidate, [])) + measured.totalItemBytes
                        <= request.maxSerializedBytes;
                };
                const page = await transcript.pageClaudeExternalSessionTranscript({
                    source: validation.value.legacySource,
                    env,
                    providerSessionId: request.remoteSessionId,
                    direction: request.direction,
                    cursor: request.cursor,
                    projection: request.projection,
                    includeMediaReferences: request.transcriptMediaAvailable === true,
                    logger: request.logger,
                    maxBytes: request.maxSerializedBytes,
                    maxItems: request.maxItems,
                    signal: request.signal,
                    resultBudget: {
                        fits(candidate) {
                            return fitsPage(candidate);
                        },
                        fitsIncremental(candidate, proposedItems) {
                            return fitsPage(candidate, proposedItems);
                        },
                    },
                });
                const after = invocationFailure(request);
                if (after) return after;
                const mappedItems = itemMeasurer.mapCachedItems(page.items);
                if (mappedItems === null) {
                    return failed('agent_error', 'external_sessions_transcript_item_json');
                }
                const mapped = buildPageEnvelope(page, mappedItems);
                const measured = itemMeasurer.measureArray(page.items);
                const totalBytes = measured.valid
                    ? serializedByteLength(buildPageEnvelope(page, [])) + measured.totalItemBytes
                    : serializedByteLength(mapped);
                return totalBytes <= request.maxSerializedBytes
                    ? mapped
                    : createAgentExternalSessionsProducerOverflowFailure(
                        'external_sessions_transcript_page_byte_budget',
                    );
            } catch (error) {
                const after = invocationFailure(request);
                if (after) return after;
                if (isPluginError(error) && error.code === 'JSONL_RECORD_TOO_LARGE') return failed(error.code, error.message, false);
                if (transcript && error instanceof transcript.ClaudeTranscriptInvalidCursorError) {
                    return failed('invalid_request', 'external_sessions_transcript_cursor_invalid');
                }
                if (transcript && error instanceof transcript.ClaudeTranscriptResultBudgetTooSmallError) {
                    return createAgentExternalSessionsProducerOverflowFailure(error.message);
                }
                return failed(
                    'agent_error',
                    'external_sessions_transcript_read_failed',
                    true,
                );
            }
        },

        async readAfterTranscript(request) {
            const stopped = invocationFailure(request);
            if (stopped) return stopped;
            if (!Number.isFinite(request.maxItems) || request.maxItems < 1) {
                return failed('invalid_request', 'Claude external-session transcript limit must be positive.');
            }
            const env = readEnv();
            const validation = validateSource({ source: request.source, env });
            if (!validation.ok) return validation;
            let transcript: typeof import('./transcript.js') | undefined;
            try {
                transcript = await import('./transcript.js');
                const beforeRead = invocationFailure(request);
                if (beforeRead) return beforeRead;
                const itemMeasurer = createTranscriptItemMeasurer();
                const buildReadAfterEnvelope = (
                    candidate: ClaudeRawReadAfterPage,
                    items: readonly MappedClaudeTranscriptItem[],
                    totalCount: number,
                    lastItemId: string | undefined,
                ): AgentExternalSessionsResult<AgentExternalSessionsReadAfterTranscriptResult> => {
                    if (candidate.readAfterOutcome) return ok({ outcome: candidate.readAfterOutcome });
                    if (totalCount === 0) {
                        if (!candidate.diagnostics?.length || !candidate.nextCursor) {
                            return ok({ outcome: 'already_current' });
                        }
                        return ok({
                            outcome: 'advanced',
                            items: [],
                            nextCursor: candidate.nextCursor,
                            boundary: candidate.nextCursor,
                            hasMore: candidate.hasMore === true || candidate.truncated === true,
                            diagnostics: candidate.diagnostics,
                        });
                    }
                    if (!candidate.nextCursor || lastItemId === undefined) return ok({ outcome: 'read_failed' });
                    return ok({
                        outcome: 'advanced',
                        items,
                        nextCursor: candidate.nextCursor,
                        boundary: lastItemId,
                        hasMore: candidate.hasMore === true || candidate.truncated === true,
                        ...(candidate.diagnostics?.length ? { diagnostics: candidate.diagnostics } : {}),
                    });
                };
                const fitsReadAfter = (
                    candidate: ClaudeRawReadAfterPage,
                    proposedItems: readonly ClaudeRawTranscriptItem[] = [],
                ): boolean => {
                    if (candidate.readAfterOutcome) {
                        return serializedByteLength(ok({ outcome: candidate.readAfterOutcome })) <= request.maxSerializedBytes;
                    }
                    const measured = itemMeasurer.measureArray(candidate.items, proposedItems);
                    if (!measured.valid) {
                        return serializedByteLength(ok({ outcome: 'read_failed' })) <= request.maxSerializedBytes;
                    }
                    const lastItemId = proposedItems.length > 0
                        ? proposedItems[proposedItems.length - 1]!.id
                        : candidate.items.length > 0
                            ? candidate.items[candidate.items.length - 1]!.id
                            : undefined;
                    const envelope = buildReadAfterEnvelope(candidate, [], measured.count, lastItemId);
                    const payloadItemBytes = envelope.ok && envelope.value.outcome === 'advanced'
                        ? measured.totalItemBytes
                        : 0;
                    return serializedByteLength(envelope) + payloadItemBytes <= request.maxSerializedBytes;
                };
                const page = await transcript.readAfterClaudeExternalSessionTranscript({
                    source: validation.value.legacySource,
                    env,
                    providerSessionId: request.remoteSessionId,
                    cursor: request.cursor,
                    projection: request.projection,
                    includeMediaReferences: request.transcriptMediaAvailable === true,
                    logger: request.logger,
                    maxBytes: request.maxSerializedBytes,
                    maxItems: request.maxItems,
                    signal: request.signal,
                    resultBudget: {
                        fits(candidate) {
                            return fitsReadAfter(candidate);
                        },
                        fitsIncremental(candidate, proposedItems) {
                            return fitsReadAfter(candidate, proposedItems);
                        },
                    },
                });
                const after = invocationFailure(request);
                if (after) return after;
                if (page.readAfterOutcome) {
                    const mapped = ok({ outcome: page.readAfterOutcome } as AgentExternalSessionsReadAfterTranscriptResult);
                    return serializedByteLength(mapped) <= request.maxSerializedBytes
                        ? mapped
                        : createAgentExternalSessionsProducerOverflowFailure(
                            'Claude transcript result byte budget cannot fit the page envelope.',
                        );
                }
                const mappedItems = itemMeasurer.mapCachedItems(page.items);
                if (mappedItems === null) {
                    const mapped = ok({ outcome: 'read_failed' } as AgentExternalSessionsReadAfterTranscriptResult);
                    return serializedByteLength(mapped) <= request.maxSerializedBytes
                        ? mapped
                        : createAgentExternalSessionsProducerOverflowFailure(
                            'Claude transcript result byte budget cannot fit the page envelope.',
                        );
                }
                const lastItemId = mappedItems.at(-1)?.id;
                const mapped = buildReadAfterEnvelope(page, mappedItems, mappedItems.length, lastItemId);
                const measured = itemMeasurer.measureArray(page.items);
                const envelope = buildReadAfterEnvelope(page, [], mappedItems.length, lastItemId);
                const payloadItemBytes = measured.valid && envelope.ok && envelope.value.outcome === 'advanced'
                    ? measured.totalItemBytes
                    : 0;
                return serializedByteLength(envelope) + payloadItemBytes <= request.maxSerializedBytes
                    ? mapped
                    : createAgentExternalSessionsProducerOverflowFailure(
                        'Claude transcript result byte budget cannot fit the page envelope.',
                    );
            } catch (error) {
                const after = invocationFailure(request);
                if (after) return after;
                if (isPluginError(error) && error.code === 'JSONL_RECORD_TOO_LARGE') return failed(error.code, error.message, false);
                if (transcript && error instanceof transcript.ClaudeTranscriptResultBudgetTooSmallError) {
                    return createAgentExternalSessionsProducerOverflowFailure(error.message);
                }
                return ok({ outcome: 'read_failed' });
            }
        },
    });
}

export const claudeExternalSessionsContribution: AgentExternalSessionsContribution = createClaudeExternalSessionsContribution();
