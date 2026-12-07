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
import { join, relative, sep } from 'node:path';
import { isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';
import { discoverAgentAccountingJsonlSource } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { inspectClaudeProjectsRoot, isSafeClaudeJsonlPathSegment, lookupClaudeJsonlSessionFileWithStats, resolveClaudeJsonlSessionFile, resolveClaudeLogCompanionPath } from './files.js';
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
    ancestors: ReadonlySet<object>,
): value is AgentExternalSessionLinkDataValue {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value !== 'object') return false;
    if (ancestors.has(value)) return false;
    const nextAncestors = new Set(ancestors).add(value);
    if (Array.isArray(value)) {
        return value.every((entry) => isLinkDataValue(entry, nextAncestors));
    }
    if (!isPlainObject(value) || Reflect.ownKeys(value).some((key) => typeof key !== 'string')) return false;
    return Object.values(value).every((entry) => isLinkDataValue(entry, nextAncestors));
}

function isLinkData(value: unknown): value is AgentExternalSessionLinkData {
    return isPlainObject(value)
        && Reflect.ownKeys(value).every((key) => typeof key === 'string')
        && Object.values(value).every((entry) => isLinkDataValue(entry, new Set([value])));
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

function mapTranscriptPage(
    page: Readonly<{
        items: readonly Awaited<ReturnType<typeof pageClaudeJsonlExternalSessionTranscript>>['items'][number][];
        nextCursor: string | null;
        tailCursor?: string | null;
        hasMore?: boolean;
        truncated?: boolean;
        diagnostics?: AgentExternalSessionsTranscriptPage['diagnostics'];
    }>,
): AgentExternalSessionsResult<AgentExternalSessionsTranscriptPage> {
    const items = page.items.map(mapTranscriptItem);
    if (items.some((item) => item === null)) {
        return failed('agent_error', 'external_sessions_transcript_item_json');
    }
    return ok({
        items: items.filter((item): item is AgentExternalSessionTranscriptItem | AgentExternalSessionTerminalObservation => item !== null),
        nextCursor: page.nextCursor,
        ...(page.tailCursor !== undefined ? { tailCursor: page.tailCursor } : {}),
        ...(page.hasMore !== undefined ? { hasMore: page.hasMore } : {}),
        ...(page.truncated !== undefined ? { truncated: page.truncated } : {}),
        ...(page.diagnostics !== undefined ? { diagnostics: page.diagnostics } : {}),
    });
}

function mapReadAfterPage(
    page: Parameters<typeof mapTranscriptPage>[0] & Readonly<{
        readAfterOutcome?: 'already_current' | 'gap_or_cursor_expired' | 'source_replaced' | 'source_unavailable';
        diagnostics?: readonly Readonly<{
            code: string;
            severity: 'benign' | 'required';
            count: number;
            positions: readonly number[];
        }>[];
    }>,
): AgentExternalSessionsResult<AgentExternalSessionsReadAfterTranscriptResult> {
    if (page.readAfterOutcome) return ok({ outcome: page.readAfterOutcome });
    const mapped = mapTranscriptPage(page);
    if (!mapped.ok) return ok({ outcome: 'read_failed' });
    if (mapped.value.items.length === 0) {
        if (!page.diagnostics?.length || !mapped.value.nextCursor) {
            return ok({ outcome: 'already_current' });
        }
        return ok({
            outcome: 'advanced',
            items: [],
            nextCursor: mapped.value.nextCursor,
            boundary: mapped.value.nextCursor,
            hasMore: page.hasMore === true || page.truncated === true,
            diagnostics: page.diagnostics,
        });
    }
    if (!mapped.value.nextCursor) return ok({ outcome: 'read_failed' });
    return ok({
        outcome: 'advanced',
        items: mapped.value.items,
        nextCursor: mapped.value.nextCursor,
        boundary: mapped.value.items.at(-1)!.id,
        hasMore: page.hasMore === true || page.truncated === true,
        ...(page.diagnostics?.length ? { diagnostics: page.diagnostics } : {}),
    });
}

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

function serializedByteLength(value: unknown): number {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function readProjectId(linkData: AgentExternalSessionLinkData | undefined): string | null {
    const projectId = readOptionalString(linkData?.projectId);
    return projectId && isSafeClaudeJsonlPathSegment(projectId) ? projectId : null;
}

async function lookupLocalHistoryLog(
    request: Readonly<{ remoteSessionId: string; linkData?: AgentExternalSessionLinkData }>,
    source: ClaudeExternalSessionSource,
    env: NodeJS.ProcessEnv,
    signal: AbortSignal,
) {
    const projectId = readProjectId(request.linkData);
    if ((request.linkData?.projectId !== undefined && !projectId) || (source.projectId && projectId && source.projectId !== projectId)) {
        return failed('invalid_request', 'local_history_invalid_project');
    }
    const log = await lookupClaudeJsonlSessionFileWithStats({
        source: projectId ? { ...source, projectId } : source,
        env, signal, remoteSessionId: request.remoteSessionId,
    });
    if ('filePath' in log) return ok(log);
    if (log.code === 'transcript_missing') return ok(null);
    if (log.code === 'invalid_session_id') return failed('invalid_request', 'local_history_invalid_session_id');
    if (log.code === 'permission_denied') return failed('not_authorized', 'local_history_log_permission_denied');
    return failed('source_invalid', 'local_history_log_unavailable');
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
                const candidates = new Map<string, AgentExternalSessionCandidate>();
                for (const path of request.paths) {
                    request.signal.throwIfAborted();
                    if (!isCanonicalAbsolutePathInsideRoot(root.projectsRoot, path)) continue;
                    const [projectId, leaf, ...descendant] = relative(root.projectsRoot, path).split(sep);
                    if (!projectId || !leaf || !isSafeClaudeJsonlPathSegment(projectId) || !isSafeClaudeJsonlPathSegment(leaf)
                        || (source.projectId && source.projectId !== projectId)) continue;
                    const projectPath = join(root.projectsRoot, projectId);
                    if (!(await readLocalHistoryPathStats(projectPath))?.isDirectory()) continue;
                    const leafStats = await readLocalHistoryPathStats(join(projectPath, leaf));
                    const primary = descendant.length === 0 && leaf.endsWith('.jsonl') && leafStats?.isFile();
                    if (!primary && !leafStats?.isDirectory()) continue;
                    const remoteSessionId = primary ? leaf.slice(0, -'.jsonl'.length) : leaf;
                    if (!isSafeClaudeJsonlPathSegment(remoteSessionId)) continue;
                    const key = `${projectId}\0${remoteSessionId}`;
                    if (candidates.has(key)) continue;
                    const log = await lookupLocalHistoryLog({ remoteSessionId, linkData: { projectId } }, source, env, request.signal);
                    if (!log.ok) return log;
                    if (!log.value) continue;
                    const { filePath, stats } = log.value;
                    const companion = resolveClaudeLogCompanionPath(filePath, remoteSessionId);
                    if (!primary && descendant.length > 0) {
                        const physicalPath = await realpath(path).catch(error => {
                            if (missingPath(error)) return null;
                            throw error;
                        });
                        if (!physicalPath || relative(path, physicalPath) !== ''
                            || !isCanonicalAbsolutePathInsideRoot(companion, physicalPath)) continue;
                    }
                    candidates.set(key, { remoteSessionId, linkData: { projectId },
                        resolvedSource: { ...validation.value.publicSource, projectId }, updatedAtMs: Math.trunc(stats.mtimeMs),
                        logFacts: { primaryPath: filePath, sizeBytes: stats.size, relatedPaths: [companion] } });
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
                const logs = [];
                for (const candidate of request.candidates) {
                    const log = await lookupLocalHistoryLog(candidate, source.value.legacySource, env, request.signal);
                    if (!log.ok) return log;
                    const { remoteSessionId } = candidate;
                    if (!log.value) {
                        logs.push({ remoteSessionId, exists: false, sizeBytes: null, subagentTranscripts: null, paths: null, mtimeMs: null });
                        continue;
                    }
                    const { filePath, stats } = log.value;
                    const companions = request.includeCompanions === false
                        ? { paths: [filePath], subagentTranscripts: null }
                        : await readLocalHistoryCompanions(filePath, remoteSessionId);
                    logs.push({ remoteSessionId, exists: true, sizeBytes: stats.size, mtimeMs: stats.mtimeMs, ...companions });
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
                const mapPage = (page: Parameters<typeof mapTranscriptPage>[0]) => {
                    const mapped = mapTranscriptPage(page);
                    if (!mapped.ok || !page.tailCursor || validation.value.publicSource.projectId) return mapped;
                    const projectId = readClaudeTranscriptTailProject(page.tailCursor);
                    if (!projectId) return mapped;
                    return ok({ ...mapped.value, tailCursorSource: { ...validation.value.publicSource, projectId } });
                };
                const page = await transcript.pageClaudeExternalSessionTranscript({
                    source: validation.value.legacySource,
                    env,
                    providerSessionId: request.remoteSessionId,
                    direction: request.direction,
                    cursor: request.cursor,
                    projection: request.projection,
                    includeMediaReferences: request.transcriptMediaAvailable === true,
                    maxBytes: request.maxSerializedBytes,
                    maxItems: request.maxItems,
                    signal: request.signal,
                    resultBudget: {
                        fits(page) {
                            const mapped = mapPage(page);
                            return mapped.ok
                                && serializedByteLength(mapped) <= request.maxSerializedBytes;
                        },
                    },
                });
                const after = invocationFailure(request);
                if (after) return after;
                const mapped = mapPage(page);
                return serializedByteLength(mapped) <= request.maxSerializedBytes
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
                const page = await transcript.readAfterClaudeExternalSessionTranscript({
                    source: validation.value.legacySource,
                    env,
                    providerSessionId: request.remoteSessionId,
                    cursor: request.cursor,
                    projection: request.projection,
                    includeMediaReferences: request.transcriptMediaAvailable === true,
                    maxBytes: request.maxSerializedBytes,
                    maxItems: request.maxItems,
                    signal: request.signal,
                    resultBudget: {
                        fits(page) {
                            const mapped = mapReadAfterPage(page);
                            return mapped.ok
                                && serializedByteLength(mapped) <= request.maxSerializedBytes;
                        },
                    },
                });
                const after = invocationFailure(request);
                if (after) return after;
                const mapped = mapReadAfterPage(page);
                return serializedByteLength(mapped) <= request.maxSerializedBytes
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
