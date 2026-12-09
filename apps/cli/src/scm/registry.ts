import { dirname, join, resolve } from 'node:path';

import type { ScmBackendId, ScmBackendPreference, ScmRepoMode } from '@happier-dev/protocol';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';

import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import {
    currentWorkspaceSource,
    type WorkspaceEntryStats,
    type WorkspaceSource,
} from '@/workspaces/source/workspaceSource';

import { readScmRequesterCredentials } from './accountScope';
import { isDefaultHostRegisteredScmBackend } from './pluginBackends/registeredScmBackendAdapter';
import { readScmCommandRunner } from './runtime';
import type { ScmBackend, ScmRepoDetection } from './types';

export type ScmBackendSelection = {
    backend: ScmBackend;
    detection: ScmRepoDetection;
    mode: ScmRepoMode;
};

export type ScmBackendSelectionInput = {
    cwd: string;
    workingDirectory: string;
    backendPreference?: ScmBackendPreference;
    includeRetainedWorktrees?: boolean;
};

type StatFingerprint = Readonly<{
    dev: number;
    ino: number;
    mode: number;
    size: number;
    mtimeMs: number;
    ctimeMs: number;
    uid: number | null;
    gid: number | null;
    isDirectory: boolean;
}>;

type CachedDetectionItem = Readonly<{
    backendId: string;
    detection: ScmRepoDetection;
    rootStat: StatFingerprint;
    markerPath: string;
    markerStat: StatFingerprint;
    configPath?: string;
    configStat?: StatFingerprint | null;
    intermediateDirs: readonly string[];
}>;

type CachedLocalDetectionEntry = Readonly<{
    cwd: string;
    cwdStat: StatFingerprint;
    hasSaplingBackend: boolean;
    items: readonly CachedDetectionItem[];
}>;

type RawDetectionItem = Readonly<{
    backendId: string;
    detection: ScmRepoDetection;
}>;

const LOCAL_DETECTION_CACHE_MAX_ENTRIES = 256;
const MAX_INTERMEDIATE_DIR_DEPTH = 64;

const localDetectionCache = new Map<string, CachedLocalDetectionEntry>();
const localDetectionInFlight = new Map<string, Promise<readonly RawDetectionItem[]>>();

export function clearLocalScmRepoDetectionCache(): void {
    localDetectionCache.clear();
    localDetectionInFlight.clear();
}

function readStatFingerprint(stats: WorkspaceEntryStats): StatFingerprint {
    const rawUid = Reflect.get(stats, 'uid');
    const rawGid = Reflect.get(stats, 'gid');
    return {
        dev: stats.dev,
        ino: stats.ino,
        mode: stats.mode,
        size: stats.size,
        mtimeMs: stats.mtimeMs,
        ctimeMs: stats.ctimeMs,
        uid: typeof rawUid === 'number' ? rawUid : null,
        gid: typeof rawGid === 'number' ? rawGid : null,
        isDirectory: stats.isDirectory(),
    };
}

function statIdentityMatches(a: StatFingerprint, b: StatFingerprint, checkContentTimestamps: boolean): boolean {
    if (a.dev !== b.dev || a.ino !== b.ino || a.mode !== b.mode || a.uid !== b.uid || a.gid !== b.gid || a.isDirectory !== b.isDirectory) {
        return false;
    }
    if (!checkContentTimestamps) return true;
    return a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

function isEnoent(error: unknown): boolean {
    return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'ENOENT');
}

async function readOptionalLstat(source: WorkspaceSource, path: string): Promise<StatFingerprint | null | 'error'> {
    try {
        return readStatFingerprint(await source.lstat(path));
    } catch (error) {
        return isEnoent(error) ? null : 'error';
    }
}

function collectIntermediateDirs(cwd: string, rootPath: string): readonly string[] | null {
    const normalizedRoot = resolve(rootPath);
    let current = resolve(cwd);
    const dirs: string[] = [];
    for (let depth = 0; depth <= MAX_INTERMEDIATE_DIR_DEPTH; depth += 1) {
        if (current === normalizedRoot) return dirs;
        dirs.push(current);
        const parent = dirname(current);
        if (parent === current) return null;
        current = parent;
    }
    return null;
}

function backendSupportsSapling(backend: ScmBackend): boolean {
    return (backend.selection.preferenceAllowedModes?.includes('.sl') ?? false)
        || (backend.selection.modeSelectionScores['.sl'] ?? 0) > 0;
}

function resolveLocalDetectionCacheKey(
    backends: readonly ScmBackend[],
    input: Readonly<{ cwd: string; includeRetainedWorktrees?: boolean }>,
): Readonly<{ key: string; source: WorkspaceSource; hasSaplingBackend: boolean }> | null {
    if (backends.length === 0) return null;
    const source = currentWorkspaceSource();
    if (source.kind !== 'local') return null;
    if (readScmCommandRunner() !== undefined) return null;
    if (readScmRequesterCredentials() !== undefined) return null;
    if (!backends.every(isDefaultHostRegisteredScmBackend)) return null;

    const env = sessionProcessEnvironment();
    // Explicit Git directory overrides bypass normal upward marker discovery; always probe Git directly.
    if (env.GIT_DIR || env.GIT_WORK_TREE || env.GIT_COMMON_DIR) return null;

    const envKey = [
        env.PATH ?? '',
        env.GIT_CEILING_DIRECTORIES ?? '',
        env.GIT_DISCOVERY_ACROSS_FILESYSTEM ?? '',
    ].join('\0');
    const backendIds = backends.map((backend) => backend.id).join('\0');
    return {
        key: JSON.stringify([source.id, backendIds, envKey, input.cwd, Boolean(input.includeRetainedWorktrees)]),
        source,
        hasSaplingBackend: backends.some(backendSupportsSapling),
    };
}

async function isCachedLocalDetectionCurrent(
    source: WorkspaceSource,
    entry: CachedLocalDetectionEntry,
): Promise<boolean> {
    const cwdStat = await readOptionalLstat(source, entry.cwd);
    if (cwdStat === null || cwdStat === 'error' || !statIdentityMatches(entry.cwdStat, cwdStat, false)) {
        return false;
    }

    const itemChecks = await Promise.all(entry.items.map(async (item) => {
        const rootPath = item.detection.rootPath;
        if (!rootPath) return false;
        const [rootStat, markerStat, configStat] = await Promise.all([
            readOptionalLstat(source, rootPath),
            readOptionalLstat(source, item.markerPath),
            item.configPath ? readOptionalLstat(source, item.configPath) : Promise.resolve(undefined),
        ]);
        if (rootStat === null || rootStat === 'error' || !statIdentityMatches(item.rootStat, rootStat, false)) {
            return false;
        }
        // For a `.git` / `.sl` directory, routine Git writes (index.lock, refs, checkpoint
        // cache) update directory mtime/ctime without altering repository identity; check inode/
        // owner/mode on the directory and full timestamps on `.git/config`. For a linked-worktree
        // `.git` file, check size and timestamps so pointer edits invalidate immediately.
        if (markerStat === null || markerStat === 'error' || !statIdentityMatches(item.markerStat, markerStat, !item.markerStat.isDirectory)) {
            return false;
        }
        if (item.configPath !== undefined) {
            if (configStat === 'error') return false;
            if (item.configStat === null) {
                if (configStat !== null) return false;
            } else if (configStat === null || configStat === undefined || !statIdentityMatches(item.configStat!, configStat, true)) {
                return false;
            }
        }
        if (entry.hasSaplingBackend && item.detection.mode === '.git') {
            const slMarker = await readOptionalLstat(source, join(rootPath, '.sl'));
            if (slMarker !== null) return false;
        }
        if (item.intermediateDirs.length > 0) {
            const nestedChecks = await Promise.all(item.intermediateDirs.flatMap((dir) => [
                readOptionalLstat(source, join(dir, '.git')),
                ...(entry.hasSaplingBackend ? [readOptionalLstat(source, join(dir, '.sl'))] : []),
            ]));
            if (nestedChecks.some((stat) => stat !== null)) return false;
        }
        return true;
    }));

    return itemChecks.every(Boolean);
}

async function captureLocalDetectionEntry(
    source: WorkspaceSource,
    cwd: string,
    hasSaplingBackend: boolean,
    items: readonly RawDetectionItem[],
): Promise<CachedLocalDetectionEntry | null> {
    if (items.length === 0) return null;
    const cwdStat = await readOptionalLstat(source, cwd);
    if (cwdStat === null || cwdStat === 'error') return null;

    const capturedItems: CachedDetectionItem[] = [];
    for (const item of items) {
        const { detection } = item;
        if (!detection.isRepo || !detection.rootPath || (detection.mode !== '.git' && detection.mode !== '.sl')) {
            return null;
        }
        const intermediateDirs = collectIntermediateDirs(cwd, detection.rootPath);
        if (!intermediateDirs) return null;

        const markerPath = join(detection.rootPath, detection.mode);
        const [rootStat, markerStat] = await Promise.all([
            readOptionalLstat(source, detection.rootPath),
            readOptionalLstat(source, markerPath),
        ]);
        if (rootStat === null || rootStat === 'error' || markerStat === null || markerStat === 'error') {
            return null;
        }

        let configPath: string | undefined;
        let configStat: StatFingerprint | null | undefined;
        if (detection.mode === '.git' && markerStat.isDirectory) {
            configPath = join(markerPath, 'config');
            const observedConfig = await readOptionalLstat(source, configPath);
            if (observedConfig === 'error') return null;
            configStat = observedConfig;
        }

        capturedItems.push({
            backendId: item.backendId,
            detection,
            rootStat,
            markerPath,
            markerStat,
            ...(configPath !== undefined ? { configPath, configStat } : {}),
            intermediateDirs,
        });
    }

    return {
        cwd,
        cwdStat,
        hasSaplingBackend,
        items: capturedItems,
    };
}

function storeLocalDetectionCacheEntry(key: string, entry: CachedLocalDetectionEntry): void {
    localDetectionCache.delete(key);
    localDetectionCache.set(key, entry);
    if (localDetectionCache.size > LOCAL_DETECTION_CACHE_MAX_ENTRIES) {
        const oldestKey = localDetectionCache.keys().next().value;
        if (oldestKey !== undefined) {
            localDetectionCache.delete(oldestKey);
        }
    }
}

function modeRank(mode: ScmRepoMode): number {
    if (mode === '.sl') return 100;
    return 50;
}

export function resolveScmBackendById(backends: readonly ScmBackend[], id: ScmBackendId): ScmBackend | null {
    const exact = backends.find((backend) => backend.id === id);
    if (exact) return exact;

    const localMatches = backends.filter((backend) => backend.localId === id);
    return localMatches.length === 1 ? localMatches[0] : null;
}

function resolveModeSelectionScore(input: { backend: ScmBackend; mode: ScmRepoMode }): number {
    return input.backend.selection.modeSelectionScores[input.mode] ?? 0;
}

function isPreferenceAllowedForMode(input: { backend: ScmBackend; mode: ScmRepoMode }): boolean {
    const allowedModes = input.backend.selection.preferenceAllowedModes ?? ['.git'];
    return allowedModes.includes(input.mode);
}

export function createScmBackendRegistry(backends: readonly ScmBackend[]) {
    const backendsById = new Map(backends.map((backend) => [backend.id, backend] as const));

    function hydrateDetections(items: readonly RawDetectionItem[]): Array<{ backend: ScmBackend; detection: ScmRepoDetection }> {
        const hydrated: Array<{ backend: ScmBackend; detection: ScmRepoDetection }> = [];
        for (const item of items) {
            const backend = backendsById.get(item.backendId);
            if (backend) {
                hydrated.push({ backend, detection: item.detection });
            }
        }
        return hydrated;
    }

    async function probeAllBackends(input: { cwd: string; includeRetainedWorktrees?: boolean }): Promise<RawDetectionItem[]> {
        const results = await Promise.allSettled(
            backends.map(async (backend) => ({
                backendId: backend.id,
                detection: await backend.detectRepo({ cwd: input.cwd,
                    ...(input.includeRetainedWorktrees ? { includeRetainedWorktrees: true } : {}) }),
            }))
        );
        const detectedRepositories = results.flatMap((result) => (
            result.status === 'fulfilled'
            && result.value.detection.isRepo
            && result.value.detection.mode !== null
                ? [result.value]
                : []
        ));
        if (detectedRepositories.length > 0) return detectedRepositories;

        // Prefer a detector's authoritative negative over other backends' failed probes.
        // When none answered, missing tools are inapplicable, but an installed tool's failed
        // probe must remain undetermined rather than publish a confident negative (`F-SCM-1`).
        const answeredAuthoritatively = results.some((result) => result.status === 'fulfilled');
        if (answeredAuthoritatively) return [];

        const detectorFailure = results.find((result) => (
            result.status === 'rejected'
            && !(typeof result.reason === 'object'
                && result.reason !== null
                && 'errorCode' in result.reason
                && result.reason.errorCode === SCM_OPERATION_ERROR_CODES.BACKEND_NOT_INSTALLED)
        ));
        if (detectorFailure?.status === 'rejected') throw detectorFailure.reason;
        return [];
    }

    async function detectAll(input: { cwd: string; includeRetainedWorktrees?: boolean }): Promise<Array<{ backend: ScmBackend; detection: ScmRepoDetection }>> {
        const cacheContext = resolveLocalDetectionCacheKey(backends, input);
        if (!cacheContext) {
            return hydrateDetections(await probeAllBackends(input));
        }

        const cached = localDetectionCache.get(cacheContext.key);
        if (cached) {
            if (await isCachedLocalDetectionCurrent(cacheContext.source, cached)) {
                // Refresh LRU recency on verified hit.
                localDetectionCache.delete(cacheContext.key);
                localDetectionCache.set(cacheContext.key, cached);
                return hydrateDetections(cached.items);
            }
            localDetectionCache.delete(cacheContext.key);
        }

        const existingInFlight = localDetectionInFlight.get(cacheContext.key);
        if (existingInFlight) {
            return hydrateDetections(await existingInFlight);
        }

        const probePromise = probeAllBackends(input).then(async (detected) => {
            if (detected.length > 0) {
                const captured = await captureLocalDetectionEntry(
                    cacheContext.source,
                    input.cwd,
                    cacheContext.hasSaplingBackend,
                    detected,
                );
                if (captured) {
                    storeLocalDetectionCacheEntry(cacheContext.key, captured);
                }
            }
            return detected;
        });
        localDetectionInFlight.set(cacheContext.key, probePromise);
        try {
            return hydrateDetections(await probePromise);
        } finally {
            if (localDetectionInFlight.get(cacheContext.key) === probePromise) {
                localDetectionInFlight.delete(cacheContext.key);
            }
        }
    }

    async function selectBackend(input: ScmBackendSelectionInput): Promise<ScmBackendSelection | null> {
        const detections = await detectAll({ cwd: input.cwd, includeRetainedWorktrees: input.includeRetainedWorktrees });
        if (detections.length === 0) return null;

        const preference = input.backendPreference;
        if (preference?.kind === 'prefer') {
            const preferredBackend = resolveScmBackendById(backends, preference.backendId);
            const preferredDetection = detections.find((entry) => entry.backend.id === preferredBackend?.id);
            if (
                preferredDetection
                && preferredDetection.detection.mode
                && isPreferenceAllowedForMode({
                    backend: preferredDetection.backend,
                    mode: preferredDetection.detection.mode,
                })
            ) {
                return {
                    backend: preferredDetection.backend,
                    detection: preferredDetection.detection,
                    mode: preferredDetection.detection.mode,
                };
            }
        }

        const best = detections
            .slice()
            .sort((a, b) => {
                const modeScoreA = resolveModeSelectionScore({ backend: a.backend, mode: a.detection.mode! });
                const modeScoreB = resolveModeSelectionScore({ backend: b.backend, mode: b.detection.mode! });
                if (modeScoreA !== modeScoreB) {
                    return modeScoreB - modeScoreA;
                }
                return modeRank(b.detection.mode!) - modeRank(a.detection.mode!);
            })[0];
        if (!best || !best.detection.mode) return null;

        return {
            backend: best.backend,
            detection: best.detection,
            mode: best.detection.mode,
        };
    }

    return {
        listBackends: () => backends,
        selectBackend,
    };
}

export type ScmBackendRegistry = ReturnType<typeof createScmBackendRegistry>;
