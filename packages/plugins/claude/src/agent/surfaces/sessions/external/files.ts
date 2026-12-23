import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, opendir, readdir, realpath, stat } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';

import { isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';
import { compareExternalSessionCandidatePrecedence } from '@happier-dev/plugin-sdk/sessions/external';
import type { ClaudeHandoffExportDiagnosticV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import { readClaudeProviderIdentityValue } from '../../../../protocol/providerIdentity.js';
import { resolveClaudeConfigDir, type ClaudeExternalSessionSource } from './source.js';

export type ResolvedClaudeJsonlSessionFile = Readonly<{
    filePath: string;
    fileRelPath: string;
    projectId: string;
}>;

export type DiscoveredClaudeJsonlSession = Readonly<{
    remoteSessionId: string;
    projectId: string;
    filePath: string;
    updatedAtMs: number;
}>;

export type ClaudeJsonlSessionTraversalEntry = DiscoveredClaudeJsonlSession & Readonly<{
    sizeBytes: number;
    traversalKey: string;
    scanPosition: ClaudeJsonlSessionScanPosition;
    /** Source generation scoped to this entry's own resume point. */
    sourceGeneration: string;
}>;

export type ClaudeJsonlSessionScanPoint = Readonly<{
    scanPosition: ClaudeJsonlSessionScanPosition;
    sourceGeneration: string;
}>;

export class ClaudeCandidateSourceChangedError extends Error {
    readonly name = 'ClaudeCandidateSourceChangedError';
}

export type ClaudeJsonlSessionScanPosition = Readonly<{
    projectId: string;
    sessionEntryOffset: number;
    /** Last fully visited recent-first file, independent of directory offsets. */
    recent?: Readonly<{ updatedAtMs: number; remoteSessionId: string }>;
}>;

export type ClaudeJsonlSessionIdSnapshot = Readonly<{
    matches: readonly DiscoveredClaudeJsonlSession[];
    sourceGeneration: string;
}>;

type AuthorizedClaudeProjectsRoot = Readonly<{
    projectsRoot: string;
}>;

type ClaudeTranscriptPathKind = Exclude<ClaudeHandoffExportDiagnosticV1['details']['pathKind'], 'linked_source_root'>;

export type ClaudeTranscriptLookupFailure = Readonly<{
    code: Exclude<ClaudeHandoffExportDiagnosticV1['code'], 'working_directory_missing'>;
    pathKind: ClaudeTranscriptPathKind;
}>;

export function classifyClaudeTranscriptLookupError(error: unknown, pathKind: ClaudeTranscriptPathKind): ClaudeTranscriptLookupFailure {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
    switch (code) {
        case 'ENOENT': return { code: 'transcript_missing', pathKind };
        case 'EACCES':
        case 'EPERM': return { code: 'permission_denied', pathKind };
        case 'ENOTDIR': return { code: 'not_directory', pathKind };
        default: return { code: 'lookup_failed', pathKind };
    }
}

export async function readClaudeJsonlFileSize(
    filePath: string,
    signal?: AbortSignal,
): Promise<number> {
    throwIfAborted(signal);
    try {
        const file = await stat(filePath);
        throwIfAborted(signal);
        return file.isFile() ? file.size : 0;
    } catch {
        throwIfAborted(signal);
        return 0;
    }
}

export function isSafeClaudeJsonlPathSegment(value: string): boolean {
    if (!value) return false;
    if (value.includes('/') || value.includes('\\') || value.includes('\0')) return false;
    return value !== '.' && value !== '..';
}

export function readClaudeProjectTranscriptPath(projectsRoot: string, filePath: string): readonly [string, string, ...string[]] | null {
    if (!isCanonicalAbsolutePathInsideRoot(projectsRoot, filePath)) return null;
    const [projectId, leaf, ...descendants] = relative(projectsRoot, filePath).split(sep);
    if (!projectId || !leaf || !isSafeClaudeJsonlPathSegment(projectId) || !isSafeClaudeJsonlPathSegment(leaf)) return null;
    return [projectId, leaf, ...descendants];
}

export function describeOpenedClaudeTranscriptSource(
    configDir: string,
    providerSessionId: string,
    nativeSessionLogPath: string | null,
): ClaudeExternalSessionSource | null {
    if (!nativeSessionLogPath) return null;
    const address = readClaudeProjectTranscriptPath(join(configDir, 'projects'), nativeSessionLogPath);
    if (!address || address.length !== 2 || address[1] !== `${providerSessionId}.jsonl`) return null;
    return { kind: 'claudeConfig', configDir, projectId: address[0] };
}

/** A session's auxiliary data belongs beside its primary JSONL file. */
export function resolveClaudeLogCompanionPath(filePath: string, remoteSessionId: string): string {
    return join(dirname(filePath), remoteSessionId);
}

const DISCOVERY_CONCURRENCY = 16;

function throwIfAborted(signal: AbortSignal | undefined): void {
    signal?.throwIfAborted();
}

/**
 * Fingerprints the enumerated project set. This is the whole answer for lookups
 * whose result IS every project, so any project appearing or disappearing must
 * invalidate them.
 */
function resolveProjectListGeneration(projectIds: readonly string[]): string {
    const hash = createHash('sha256');
    hash.update(`projects:${projectIds.length}\n`);
    for (const projectId of projectIds) {
        hash.update(`${projectId}\n`);
    }
    return hash.digest('base64url');
}

/**
 * Fingerprints exactly what a resume point depends on: the directory whose raw
 * `opendir` entry offsets the cursor resumes at. Resumption anchors on the resume
 * project name plus an offset inside that one directory, so projects created or
 * removed anywhere else cannot shift the anchor and must not invalidate the
 * cursor.
 */
async function resolveResumeProjectGeneration(
    projectsDir: string,
    resumeProjectId: string | null,
    signal?: AbortSignal,
): Promise<string> {
    throwIfAborted(signal);
    const hash = createHash('sha256');
    hash.update('resume\n');
    if (!resumeProjectId) {
        hash.update('none\n');
        return hash.digest('base64url');
    }
    const project = await stat(join(projectsDir, resumeProjectId), { bigint: true }).catch(() => null);
    throwIfAborted(signal);
    hash.update(project?.isDirectory()
        ? `${resumeProjectId}:${project.dev}:${project.ino}:${project.mtimeNs}:${project.ctimeNs}\n`
        : `${resumeProjectId}:missing\n`);
    return hash.digest('base64url');
}

/**
 * Reads one deterministic lexical metadata chunk, statting only that chunk.
 * Content search orders the native file metadata set by recency
 * before reading bodies, so a large old project cannot hide recent work.
 */
export async function pageClaudeJsonlSessionFiles(params: Readonly<{
    source: ClaudeExternalSessionSource;
    env: NodeJS.ProcessEnv;
    afterTraversalKey?: string | null;
    scanPosition?: ClaudeJsonlSessionScanPosition | null;
    skip?: number;
    limit: number;
    order?: 'recent';
    updatedAfterMs?: number;
    signal?: AbortSignal;
    recentWindow?: Readonly<{ startedAtMs: number; changedBeforeMs?: number }>;
    unfinished?: ClaudeJsonlSessionScanPosition;
}>): Promise<Readonly<{
    entries: readonly ClaudeJsonlSessionTraversalEntry[];
    hasMore: boolean;
    /** Source generation scoped to the resume point this chunk was asked to continue from. */
    sourceGeneration: string;
    nextScanPoint: ClaudeJsonlSessionScanPoint | null;
    scanned: number;
}>> {
    throwIfAborted(params.signal);
    const configDir = resolveClaudeConfigDir({ source: params.source, env: params.env });
    const authorizedProjectsRoot = await resolveAuthorizedClaudeProjectsRoot({
        configDir,
        ...(params.signal ? { signal: params.signal } : {}),
    });
    if (!authorizedProjectsRoot) {
        return {
            entries: [],
            hasMore: false,
            sourceGeneration: createHash('sha256').update('empty').digest('base64url'),
            nextScanPoint: null,
            scanned: 0,
        };
    }
    const projectsDir = authorizedProjectsRoot.projectsRoot;
    const preferredProjectId = resolvePreferredProjectId(params.source);
    const afterTraversalKey = params.afterTraversalKey ?? '';
    const skip = Math.max(0, Math.trunc(params.skip ?? 0));
    const limit = Math.max(1, Math.trunc(params.limit));
    const projectEntries = await readdir(projectsDir, { withFileTypes: true }).catch(() => []);
    const projectIds = projectEntries
        .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
        .map((entry) => String(entry.name))
        .filter((projectId) => isSafeClaudeJsonlPathSegment(projectId))
        .filter((projectId) => !preferredProjectId || projectId === preferredProjectId)
        .sort((left, right) => left.localeCompare(right));
    if (projectIds.length === 0) {
        return {
            entries: [],
            hasMore: false,
            sourceGeneration: createHash('sha256').update('empty').digest('base64url'),
            nextScanPoint: null,
            scanned: 0,
        };
    }
    const capturedGenerations = new Map<string, string>();
    const captureSourceGeneration = async (resumeProjectId: string | null): Promise<string> => {
        const key = resumeProjectId ?? '';
        const captured = capturedGenerations.get(key);
        if (captured !== undefined) return captured;
        const generation = await resolveResumeProjectGeneration(
            projectsDir,
            resumeProjectId,
            params.signal,
        );
        capturedGenerations.set(key, generation);
        return generation;
    };
    const sourceGeneration = params.order === 'recent' ? '' : await captureSourceGeneration(params.scanPosition?.projectId ?? null);
    const entries: ClaudeJsonlSessionTraversalEntry[] = [];
    let skipped = 0;
    let hasMore = false;
    let nextScanPoint: ClaudeJsonlSessionScanPoint | null = null;
    if (params.order === 'recent') {
        type RecentFileTask = Readonly<{
            projectId: string;
            authorizedProjectPath: string;
            fileName: string;
            remoteSessionId: string;
            traversalKey: string;
            offset: number;
        }>;
        const tasks: RecentFileTask[] = [];
        await mapWithConcurrency(projectIds, DISCOVERY_CONCURRENCY, async (projectId) => {
            const authorizedProject = await inspectClaudeProjectPath({
                projectsRoot: projectsDir,
                projectPath: join(projectsDir, projectId),
                ...(params.signal ? { signal: params.signal } : {}),
            });
            if ('code' in authorizedProject) return;
            const directory = await readdir(authorizedProject.projectPath, { withFileTypes: true }).catch(() => null);
            throwIfAborted(params.signal);
            if (!directory) return;
            let sessionEntryOffset = 0;
            for (const entry of directory) {
                sessionEntryOffset += 1;
                if (!entry.isFile() || entry.isSymbolicLink()) continue;
                const name = String(entry.name);
                if (!name.endsWith('.jsonl')) continue;
                const remoteSessionId = name.slice(0, -'.jsonl'.length);
                if (!isSafeClaudeJsonlPathSegment(remoteSessionId)) continue;
                tasks.push({
                    projectId,
                    authorizedProjectPath: authorizedProject.projectPath,
                    fileName: name,
                    remoteSessionId,
                    traversalKey: `${projectId}\u0000${remoteSessionId}`,
                    offset: sessionEntryOffset,
                });
            }
        }, { signal: params.signal });

        await mapWithConcurrency(tasks, DISCOVERY_CONCURRENCY, async (task) => {
            const file = await inspectClaudeFileInAuthorizedProject({
                projectPath: task.authorizedProjectPath,
                fileName: task.fileName,
                ...(params.signal ? { signal: params.signal } : {}),
            });
            if ('code' in file) return;
            if (params.updatedAfterMs !== undefined && file.stats.mtimeMs < params.updatedAfterMs) return;
            const updatedAtMs = Math.trunc(file.stats.mtimeMs);
            entries.push({
                remoteSessionId: task.remoteSessionId,
                projectId: task.projectId,
                filePath: file.filePath,
                updatedAtMs,
                sizeBytes: file.stats.size,
                traversalKey: task.traversalKey,
                scanPosition: {
                    projectId: task.projectId,
                    sessionEntryOffset: task.offset,
                    recent: { updatedAtMs, remoteSessionId: task.remoteSessionId },
                },
                sourceGeneration: '',
            });
        }, { signal: params.signal });
    } else {
        for (const projectId of projectIds) {
            throwIfAborted(params.signal);
            if (params.scanPosition && projectId.localeCompare(params.scanPosition.projectId) < 0) {
                continue;
            }
            const projectPath = join(projectsDir, projectId);
            const projectSourceGeneration = await captureSourceGeneration(projectId);
            const authorizedProject = await inspectClaudeProjectPath({
                projectsRoot: projectsDir,
                projectPath,
                ...(params.signal ? { signal: params.signal } : {}),
            });
            if ('code' in authorizedProject) continue;
            const directory = await opendir(authorizedProject.projectPath).catch(() => null);
            if (!directory) continue;
            let sessionEntryOffset = 0;
            for await (const entry of directory) {
                sessionEntryOffset += 1;
                throwIfAborted(params.signal);
                if (
                    params.scanPosition
                    && projectId === params.scanPosition.projectId
                    && sessionEntryOffset <= params.scanPosition.sessionEntryOffset
                ) {
                    continue;
                }
                if (!entry.isFile() || entry.isSymbolicLink()) continue;
                const name = String(entry.name);
                if (!name.endsWith('.jsonl')) continue;
                const remoteSessionId = name.slice(0, -'.jsonl'.length);
                if (!isSafeClaudeJsonlPathSegment(remoteSessionId)) continue;
                const traversalKey = `${projectId}\u0000${remoteSessionId}`;
                if (!params.scanPosition && traversalKey.localeCompare(afterTraversalKey) <= 0) continue;
                if (skipped < skip) {
                    skipped += 1;
                    continue;
                }
                // Without a date cutoff the next directory entry is enough to
                // continue. Its metadata belongs to the next page.
                if (params.updatedAfterMs === undefined && entries.length >= limit) {
                    hasMore = true;
                    break;
                }
                const file = await inspectClaudeFileInAuthorizedProject({
                    projectPath: authorizedProject.projectPath,
                    fileName: name,
                    ...(params.signal ? { signal: params.signal } : {}),
                });
                if ('code' in file) continue;
                if (params.updatedAfterMs !== undefined && file.stats.mtimeMs < params.updatedAfterMs) continue;
                if (entries.length >= limit) {
                    hasMore = true;
                    break;
                }
                const updatedAtMs = Math.trunc(file.stats.mtimeMs);
                const scanPosition = {
                    projectId,
                    sessionEntryOffset,
                };
                entries.push({
                    remoteSessionId,
                    projectId,
                    filePath: file.filePath,
                    updatedAtMs,
                    sizeBytes: file.stats.size,
                    traversalKey,
                    scanPosition,
                    sourceGeneration: projectSourceGeneration,
                });
                nextScanPoint = { scanPosition, sourceGeneration: projectSourceGeneration };
            }
            if (hasMore) break;
        }
    }

    throwIfAborted(params.signal);
    for (const [resumeKey, captured] of params.order === 'recent' ? [] : capturedGenerations) {
        const current = await resolveResumeProjectGeneration(
            projectsDir,
            resumeKey === '' ? null : resumeKey,
            params.signal,
        );
        if (current !== captured) {
            throw new ClaudeCandidateSourceChangedError(
                'external_sessions_frontier_anchor',
            );
        }
    }
    if (params.order === 'recent') {
        const position = params.scanPosition;
        const boundary = position?.recent ? {
            projectId: position.projectId, remoteSessionId: position.recent.remoteSessionId,
            updatedAtMs: position.recent.updatedAtMs,
        } : null;
        const window = params.recentWindow;
        const pending = params.unfinished;
        const unfinished = pending?.recent ? entries.find(entry => entry.projectId === pending.projectId
            && entry.remoteSessionId === pending.recent?.remoteSessionId) : undefined;
        if (pending && !unfinished) {
            throw new ClaudeCandidateSourceChangedError('external_sessions_unfinished_file_missing');
        }
        const remaining = entries.sort(compareClaudeJsonlSessionPrecedence).filter(entry => {
            if (unfinished === entry) return false;
            if (window && (window.changedBeforeMs === undefined
                ? entry.updatedAtMs > window.startedAtMs
                : entry.updatedAtMs <= window.startedAtMs || entry.updatedAtMs > window.changedBeforeMs)) return false;
            return !boundary || compareClaudeJsonlSessionPrecedence(entry, boundary) > 0;
        });
        // The decoder revalidates the unfinished file's full identity. Keep its
        // captured position until that one file is fully visited, even after a write.
        if (unfinished && pending) remaining.unshift({ ...unfinished, scanPosition: pending });
        const skippedRemaining = remaining.slice(skip);
        const page = skippedRemaining.slice(0, limit);
        const last = page.at(-1);
        return {
            entries: page,
            hasMore: skippedRemaining.length > page.length,
            sourceGeneration: '',
            nextScanPoint: skippedRemaining.length > page.length && last
                ? { scanPosition: last.scanPosition, sourceGeneration: last.sourceGeneration } : null,
            scanned: page.length,
        };
    }
    return {
        entries,
        hasMore,
        sourceGeneration,
        nextScanPoint: hasMore ? nextScanPoint : null,
        scanned: entries.length,
    };
}

function resolvePreferredProjectId(source: ClaudeExternalSessionSource): string | null {
    if (source.kind !== 'claudeConfig') return null;
    const projectId = typeof source.projectId === 'string' ? source.projectId.trim() : '';
    return isSafeClaudeJsonlPathSegment(projectId) ? projectId : null;
}

/**
 * An unqualified Claude reference must resolve the same private candidate that
 * the host Browse index presents first. The shared precedence owner carries the
 * opaque linkData tie-break; this leaf supplies only Claude's project identity.
 */
function compareClaudeJsonlSessionPrecedence(
    left: Pick<DiscoveredClaudeJsonlSession, 'projectId' | 'remoteSessionId' | 'updatedAtMs'>,
    right: Pick<DiscoveredClaudeJsonlSession, 'projectId' | 'remoteSessionId' | 'updatedAtMs'>,
): number {
    return compareExternalSessionCandidatePrecedence(
        {
            remoteSessionId: left.remoteSessionId,
            updatedAtMs: left.updatedAtMs,
            linkData: { projectId: left.projectId },
        },
        {
            remoteSessionId: right.remoteSessionId,
            updatedAtMs: right.updatedAtMs,
            linkData: { projectId: right.projectId },
        },
    );
}

/**
 * The admitted config home owns its native `projects` entry. Connected-account
 * shared state deliberately links that entry to the native account's projects.
 * Resolve that storage root first; every project and file must remain physically
 * inside it, regardless of whether the config home or state entry is linked.
 */
async function resolveAuthorizedClaudeProjectsRoot(params: Readonly<{
    configDir: string;
    signal?: AbortSignal;
}>): Promise<AuthorizedClaudeProjectsRoot | null> {
    const result = await inspectClaudeProjectsRoot(params);
    return 'projectsRoot' in result ? result : null;
}

export async function inspectClaudeProjectsRoot(params: Readonly<{
    configDir: string;
    signal?: AbortSignal;
}>): Promise<AuthorizedClaudeProjectsRoot | ClaudeTranscriptLookupFailure> {
    const pathKind = 'claude_projects_dir';
    try {
        const configRoot = await realpath(params.configDir);
        throwIfAborted(params.signal);
        const projectsRoot = await realpath(join(configRoot, 'projects'));
        throwIfAborted(params.signal);
        if (projectsRoot === configRoot) return { code: 'root_mismatch', pathKind };
        const directory = await stat(projectsRoot);
        throwIfAborted(params.signal);
        return directory.isDirectory() ? { projectsRoot } : { code: 'not_directory', pathKind };
    } catch (error) {
        throwIfAborted(params.signal);
        return classifyClaudeTranscriptLookupError(error, pathKind);
    }
}

/**
 * The single physical authorization decision for selected Claude session files.
 * A name inside the admitted config root is not proof that the bytes are: a
 * symlink placed there points anywhere on the machine, and `stat` follows it.
 * `lstat` rejects a symlink at the file name itself; `realpath` resolves any
 * ancestor; containment is then decided against the already-admitted physical
 * projects root.
 */
type ClaudeFilePathAuthorization = Readonly<{
    projectsRoot: string;
    filePath: string;
    signal?: AbortSignal;
}>;

type ClaudeAuthorizedFile = Readonly<{ filePath: string; stats: Stats }>;
type ClaudeAuthorizedProjectDir = Readonly<{ projectPath: string }>;

export async function inspectClaudeProjectPath(params: Readonly<{
    projectsRoot: string;
    projectPath: string;
    signal?: AbortSignal;
}>): Promise<ClaudeAuthorizedProjectDir | ClaudeTranscriptLookupFailure> {
    const pathKind: ClaudeTranscriptPathKind = 'session_dir';
    try {
        const project = await lstat(params.projectPath);
        throwIfAborted(params.signal);
        if (project.isSymbolicLink()) return { code: 'root_mismatch', pathKind };
        if (!project.isDirectory()) return { code: 'not_directory', pathKind };
        const physicalProjectPath = await realpath(params.projectPath);
        throwIfAborted(params.signal);
        return isCanonicalAbsolutePathInsideRoot(params.projectsRoot, physicalProjectPath)
            ? { projectPath: physicalProjectPath }
            : { code: 'root_mismatch', pathKind };
    } catch (error) {
        throwIfAborted(params.signal);
        return classifyClaudeTranscriptLookupError(error, pathKind);
    }
}

async function inspectClaudeFileInAuthorizedProject(params: Readonly<{
    projectPath: string;
    fileName: string;
    signal?: AbortSignal;
}>): Promise<ClaudeAuthorizedFile | ClaudeTranscriptLookupFailure> {
    const pathKind: ClaudeTranscriptPathKind = 'transcript_file';
    const filePath = join(params.projectPath, params.fileName);
    try {
        const file = await lstat(filePath);
        throwIfAborted(params.signal);
        if (file.isSymbolicLink()) return { code: 'root_mismatch', pathKind };
        if (!file.isFile()) return { code: 'not_regular_file', pathKind };
        return { filePath, stats: file };
    } catch (error) {
        throwIfAborted(params.signal);
        return classifyClaudeTranscriptLookupError(error, pathKind);
    }
}

async function inspectClaudeFilePath(params: ClaudeFilePathAuthorization): Promise<ClaudeAuthorizedFile | ClaudeTranscriptLookupFailure> {
    // Exact lookup and directory enumeration must agree: a project alias is
    // never a second native identity, even when its target stays in this root.
    let pathKind: ClaudeTranscriptPathKind = 'session_dir';
    try {
        const project = await lstat(dirname(params.filePath));
        throwIfAborted(params.signal);
        if (project.isSymbolicLink()) return { code: 'root_mismatch', pathKind };
        if (!project.isDirectory()) return { code: 'not_directory', pathKind };

        pathKind = 'transcript_file';
        const file = await lstat(params.filePath);
        throwIfAborted(params.signal);
        if (file.isSymbolicLink()) return { code: 'root_mismatch', pathKind };
        if (!file.isFile()) return { code: 'not_regular_file', pathKind };
        const physicalPath = await realpath(params.filePath);
        throwIfAborted(params.signal);
        return isCanonicalAbsolutePathInsideRoot(params.projectsRoot, physicalPath)
            ? { filePath: physicalPath, stats: file }
            : { code: 'root_mismatch', pathKind };
    } catch (error) {
        throwIfAborted(params.signal);
        return classifyClaudeTranscriptLookupError(error, pathKind);
    }
}

export async function authorizeClaudeFilePath(params: ClaudeFilePathAuthorization): Promise<string | null> {
    const result = await inspectClaudeFilePath(params);
    return 'filePath' in result ? result.filePath : null;
}

type ClaudeSessionFileLookup = Readonly<{
    source: ClaudeExternalSessionSource;
    env: NodeJS.ProcessEnv;
    remoteSessionId: string;
    signal?: AbortSignal;
    authorizedProjectsRoot?: AuthorizedClaudeProjectsRoot;
    cachedProjectIds?: readonly string[];
}>;

export async function listAuthorizedClaudeProjectIds(params: Readonly<{
    projectsRoot: string;
    signal?: AbortSignal;
}>): Promise<readonly string[] | ClaudeTranscriptLookupFailure> {
    let projectEntries;
    try {
        projectEntries = await readdir(params.projectsRoot, { withFileTypes: true });
    } catch (error) {
        throwIfAborted(params.signal);
        return classifyClaudeTranscriptLookupError(error, 'claude_projects_dir');
    }
    const candidateProjectIds: string[] = [];
    for (const entry of projectEntries) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const projectId = typeof entry.name === 'string' ? entry.name : String(entry.name);
        if (!isSafeClaudeJsonlPathSegment(projectId)) continue;
        candidateProjectIds.push(projectId);
    }
    return candidateProjectIds;
}

export async function resolveClaudeJsonlSessionFile(params: ClaudeSessionFileLookup): Promise<ResolvedClaudeJsonlSessionFile | null> {
    const result = await lookupClaudeJsonlSessionFile(params);
    return 'filePath' in result ? result : null;
}

export async function lookupClaudeJsonlSessionFile(params: ClaudeSessionFileLookup): Promise<ResolvedClaudeJsonlSessionFile | ClaudeTranscriptLookupFailure> {
    const result = await lookupClaudeJsonlSessionFileWithStats(params);
    if ('code' in result) return result;
    const { stats: _stats, ...identity } = result;
    return identity;
}

type ClaudeSessionFileWithStats = ResolvedClaudeJsonlSessionFile & ClaudeAuthorizedFile;

export async function lookupClaudeJsonlSessionFileWithStats(
    params: ClaudeSessionFileLookup,
): Promise<ClaudeSessionFileWithStats | ClaudeTranscriptLookupFailure> {
    throwIfAborted(params.signal);
    const remoteSessionId = readClaudeProviderIdentityValue(params.remoteSessionId) ?? '';
    if (!isSafeClaudeJsonlPathSegment(remoteSessionId)) return { code: 'invalid_session_id', pathKind: 'transcript_file' };

    const authorizedProjectsRoot = params.authorizedProjectsRoot ?? await inspectClaudeProjectsRoot({
        configDir: resolveClaudeConfigDir({ source: params.source, env: params.env }),
        ...(params.signal ? { signal: params.signal } : {}),
    });
    if ('code' in authorizedProjectsRoot) return authorizedProjectsRoot;
    const projectsDir = authorizedProjectsRoot.projectsRoot;
    const preferredProjectId = resolvePreferredProjectId(params.source);

    const resolveInProject = async (projectId: string): Promise<ClaudeSessionFileWithStats | ClaudeTranscriptLookupFailure> => {
        const authorizedPath = await inspectClaudeFilePath({
            projectsRoot: projectsDir,
            filePath: join(projectsDir, projectId, `${remoteSessionId}.jsonl`),
            ...(params.signal ? { signal: params.signal } : {}),
        });
        if ('code' in authorizedPath) return authorizedPath;
        return {
            ...authorizedPath,
            fileRelPath: join('projects', projectId, `${remoteSessionId}.jsonl`).replace(/\\/g, '/'),
            projectId,
        };
    };

    if (preferredProjectId) {
        return await resolveInProject(preferredProjectId);
    }

    const listedProjectIds = params.cachedProjectIds ?? await listAuthorizedClaudeProjectIds({
        projectsRoot: projectsDir,
        ...(params.signal ? { signal: params.signal } : {}),
    });
    if ('code' in listedProjectIds) return listedProjectIds;
    const candidateProjectIds = listedProjectIds;
    const perProject = new Array<ClaudeSessionFileWithStats | ClaudeTranscriptLookupFailure | undefined>(candidateProjectIds.length);
    await mapWithConcurrency(candidateProjectIds, DISCOVERY_CONCURRENCY, async (projectId, index) => {
        perProject[index] = await resolveInProject(projectId);
    }, { signal: params.signal });
    let failure: ClaudeTranscriptLookupFailure | undefined;
    let newest: Readonly<{
        resolved: ClaudeSessionFileWithStats;
        candidate: DiscoveredClaudeJsonlSession;
    }> | null = null;
    for (let index = 0; index < candidateProjectIds.length; index += 1) {
        const projectId = candidateProjectIds[index]!;
        const resolved = perProject[index];
        if (!resolved) continue;
        if ('code' in resolved) {
            if (resolved.code !== 'transcript_missing') failure ??= resolved;
            continue;
        }
        const candidate = {
            remoteSessionId,
            projectId,
            filePath: resolved.filePath,
            updatedAtMs: Math.trunc(resolved.stats.mtimeMs),
        } satisfies DiscoveredClaudeJsonlSession;
        if (!newest || compareClaudeJsonlSessionPrecedence(candidate, newest.candidate) < 0) {
            newest = { resolved, candidate };
        }
    }
    return newest?.resolved ?? failure ?? { code: 'transcript_missing', pathKind: 'transcript_file' };
}

export async function findClaudeJsonlSessionsById(params: Readonly<{
    source: ClaudeExternalSessionSource;
    env: NodeJS.ProcessEnv;
    remoteSessionId: string;
    signal?: AbortSignal;
}>): Promise<ClaudeJsonlSessionIdSnapshot> {
    throwIfAborted(params.signal);
    const remoteSessionId = readClaudeProviderIdentityValue(params.remoteSessionId) ?? '';
    if (!isSafeClaudeJsonlPathSegment(remoteSessionId)) {
        return {
            matches: [],
            sourceGeneration: createHash('sha256').update('invalid').digest('base64url'),
        };
    }

    const configDir = resolveClaudeConfigDir({ source: params.source, env: params.env });
    const authorizedProjectsRoot = await resolveAuthorizedClaudeProjectsRoot({
        configDir,
        ...(params.signal ? { signal: params.signal } : {}),
    });
    if (!authorizedProjectsRoot) {
        return {
            matches: [],
            sourceGeneration: createHash('sha256').update('empty').digest('base64url'),
        };
    }
    const projectsDir = authorizedProjectsRoot.projectsRoot;
    const preferredProjectId = resolvePreferredProjectId(params.source);
    const projectIds = preferredProjectId
        ? [preferredProjectId]
        : (await readdir(projectsDir, { withFileTypes: true }).catch(() => []))
            .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
            .map((entry) => String(entry.name))
            .filter((projectId) => isSafeClaudeJsonlPathSegment(projectId))
            .sort((left, right) => left.localeCompare(right));
    const candidateSourceGeneration = projectIds.length > 0
        ? resolveProjectListGeneration(projectIds)
        : createHash('sha256').update('empty').digest('base64url');
    const generation = createHash('sha256');
    generation.update(`${candidateSourceGeneration}\n${remoteSessionId}\n`);

    type PerProjectIdProbe = Readonly<{
        session: DiscoveredClaudeJsonlSession;
        generationLine: string;
    }>;
    const perProjectProbes = new Array<PerProjectIdProbe | null>(projectIds.length).fill(null);
    const fileName = `${remoteSessionId}.jsonl`;
    await mapWithConcurrency(projectIds, DISCOVERY_CONCURRENCY, async (projectId, index) => {
        const projectPath = join(projectsDir, projectId);
        const candidatePath = join(projectPath, fileName);
        try {
            const file = await lstat(candidatePath, { bigint: true });
            throwIfAborted(params.signal);
            if (file.isSymbolicLink() || !file.isFile()) return;
            const authorizedProject = await inspectClaudeProjectPath({
                projectsRoot: authorizedProjectsRoot.projectsRoot,
                projectPath,
                ...(params.signal ? { signal: params.signal } : {}),
            });
            if ('code' in authorizedProject) return;
            const authorizedPath = join(authorizedProject.projectPath, fileName);
            perProjectProbes[index] = {
                session: {
                    remoteSessionId,
                    projectId,
                    filePath: authorizedPath,
                    updatedAtMs: Math.trunc(Number(file.mtimeMs)),
                },
                generationLine: `${projectId}:${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}\n`,
            };
        } catch {
            throwIfAborted(params.signal);
        }
    }, { signal: params.signal });

    const matches: DiscoveredClaudeJsonlSession[] = [];
    for (let index = 0; index < projectIds.length; index += 1) {
        const projectId = projectIds[index]!;
        const probe = perProjectProbes[index];
        if (!probe) {
            generation.update(`${projectId}:missing\n`);
            continue;
        }
        generation.update(probe.generationLine);
        matches.push(probe.session);
    }

    return {
        matches: matches.sort(
            (a, b) =>
                b.updatedAtMs - a.updatedAtMs
                || a.projectId.localeCompare(b.projectId),
        ),
        sourceGeneration: generation.digest('base64url'),
    };
}

export async function discoverClaudeJsonlSessions(params: Readonly<{
    source: ClaudeExternalSessionSource;
    env: NodeJS.ProcessEnv;
}>): Promise<readonly DiscoveredClaudeJsonlSession[]> {
    const configDir = resolveClaudeConfigDir({ source: params.source, env: params.env });
    const authorizedProjectsRoot = await resolveAuthorizedClaudeProjectsRoot({ configDir });
    if (!authorizedProjectsRoot) return [];
    const projectsDir = authorizedProjectsRoot.projectsRoot;
    const projectEntries = await readdir(projectsDir, { withFileTypes: true }).catch(() => []);
    const sessions: DiscoveredClaudeJsonlSession[] = [];

    const projectIds = projectEntries
        .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
        .map((entry) => (typeof entry.name === 'string' ? entry.name : String(entry.name)))
        .filter((projectId) => isSafeClaudeJsonlPathSegment(projectId));

    type DiscoverTask = Readonly<{
        projectId: string;
        authorizedProjectPath: string;
        fileName: string;
        remoteSessionId: string;
    }>;
    const tasks: DiscoverTask[] = [];
    await mapWithConcurrency(projectIds, DISCOVERY_CONCURRENCY, async (projectId) => {
        const authorizedProject = await inspectClaudeProjectPath({
            projectsRoot: authorizedProjectsRoot.projectsRoot,
            projectPath: join(projectsDir, projectId),
        });
        if ('code' in authorizedProject) return;
        const sessionEntries = await readdir(authorizedProject.projectPath, { withFileTypes: true }).catch(() => []);
        for (const sessionEntry of sessionEntries) {
            if (!sessionEntry.isFile() || sessionEntry.isSymbolicLink()) continue;
            const name = typeof sessionEntry.name === 'string' ? sessionEntry.name : String(sessionEntry.name);
            if (!name.endsWith('.jsonl')) continue;
            const remoteSessionId = name.slice(0, -'.jsonl'.length);
            if (!isSafeClaudeJsonlPathSegment(remoteSessionId)) continue;
            tasks.push({
                projectId,
                authorizedProjectPath: authorizedProject.projectPath,
                fileName: name,
                remoteSessionId,
            });
        }
    });

    await mapWithConcurrency(tasks, DISCOVERY_CONCURRENCY, async (task) => {
        const file = await inspectClaudeFileInAuthorizedProject({
            projectPath: task.authorizedProjectPath,
            fileName: task.fileName,
        });
        if ('code' in file) return;
        sessions.push({
            remoteSessionId: task.remoteSessionId,
            projectId: task.projectId,
            filePath: file.filePath,
            updatedAtMs: Math.trunc(file.stats.mtimeMs),
        });
    });

    return sessions.sort(
        (a, b) =>
            b.updatedAtMs - a.updatedAtMs
            || a.remoteSessionId.localeCompare(b.remoteSessionId)
            || a.projectId.localeCompare(b.projectId),
    );
}
