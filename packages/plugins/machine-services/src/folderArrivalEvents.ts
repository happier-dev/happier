import { watch, type BigIntStats, type FSWatcher } from 'node:fs';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { basename, join, posix, win32 } from 'node:path';
import {
    arePluginMachineMaterializationRefsEqual,
    computeCanonicalDomainSeparatedDigest,
    createCanonicalJsonSigningInput,
    type PluginInvocationContext,
} from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    createPluginEventAutomationSetupResultV1JsonSchema,
    type PluginEventObservationV1,
} from '@happier-dev/plugin-sdk/events';
import {
    defineProtocolLiteral,
    defineProtocolNumber,
    defineProtocolObject,
    defineProtocolString,
} from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import {
    runCheckpointedPluginEventObserverV1,
    type BackgroundServiceContext,
    type PluginCheckpointedEventAttemptResultV1,
    type PluginCheckpointedEventSourceAdapterV1,
    type PluginCheckpointedEventSourceDefinitionV1,
} from '@happier-dev/plugin-sdk/background-services';
import { MACHINE_SERVICES_PLUGIN_ID } from './healthSetup.js';

export const FOLDER_FILE_ARRIVED_EVENT = 'folder-file-arrived' as const;
export const FOLDER_WATCH_SETUP_ACTION_ID = 'folder-watch/setup' as const;
export const DEFAULT_FOLDER_SETTLE_MS = 5_000;

const BLOCKED_SYSTEM_PREFIXES = [
    '/etc',
    '/proc',
    '/sys',
    '/dev',
    '/bin',
    '/sbin',
    '/usr',
    '/boot',
    '/var/run',
    '/run',
] as const;

const BLOCKED_WINDOWS_SYSTEM_DIRS = [
    'windows',
    'system volume information',
] as const;

const WINDOWS_DRIVE_ABS_RE = /^[A-Za-z]:[\\/]/u;
const WINDOWS_UNC_RE = /^\\\\[^\\/]+[\\/][^\\/]+/u;
const WINDOWS_DRIVE_ROOT_RE = /^[A-Za-z]:\\$/u;
const WINDOWS_UNC_SHARE_ROOT_RE = /^\\\\[^\\]+\\[^\\]+\\?$/u;

export type FolderWatchPathValidationV1 =
    | Readonly<{ ok: true; canonicalPath: string }>
    | Readonly<{ ok: false; code: 'invalid_folder_path' | 'blocked_system_path'; message: string }>;

/**
 * Validates that a Machine-local watched directory is an absolute, normalized path
 * (POSIX, Windows drive, or Windows UNC) and refuses roots or unapproved system directories.
 */
export function validateFolderWatchPathV1(rawPath: string): FolderWatchPathValidationV1 {
    const trimmed = rawPath.trim();
    if (trimmed.length === 0 || trimmed.includes('\0')) {
        return {
            ok: false,
            code: 'invalid_folder_path',
            message: 'Folder watch path must be a non-empty absolute path.',
        };
    }

    if (WINDOWS_DRIVE_ABS_RE.test(trimmed) || WINDOWS_UNC_RE.test(trimmed)) {
        const normalized = win32.normalize(trimmed);
        if (WINDOWS_DRIVE_ROOT_RE.test(normalized) || WINDOWS_UNC_SHARE_ROOT_RE.test(normalized)) {
            return {
                ok: false,
                code: 'blocked_system_path',
                message: 'Watching the filesystem root is not allowed.',
            };
        }
        const canonicalPath = normalized.replace(/\\+$/u, '');
        if (WINDOWS_DRIVE_ABS_RE.test(canonicalPath)) {
            const afterDrive = canonicalPath.slice(3).toLowerCase();
            for (const dir of BLOCKED_WINDOWS_SYSTEM_DIRS) {
                if (afterDrive === dir || afterDrive.startsWith(`${dir}\\`)) {
                    return {
                        ok: false,
                        code: 'blocked_system_path',
                        message: `Watching system directory ${canonicalPath.slice(0, 3)}${dir} is not allowed.`,
                    };
                }
            }
        }
        return { ok: true, canonicalPath };
    }

    if (!trimmed.startsWith('/')) {
        return {
            ok: false,
            code: 'invalid_folder_path',
            message: 'Folder watch path must be a non-empty absolute path.',
        };
    }
    const normalized = posix.normalize(posix.resolve(trimmed));
    if (normalized === '/' || normalized === '') {
        return {
            ok: false,
            code: 'blocked_system_path',
            message: 'Watching the filesystem root is not allowed.',
        };
    }
    for (const prefix of BLOCKED_SYSTEM_PREFIXES) {
        if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
            return {
                ok: false,
                code: 'blocked_system_path',
                message: `Watching system directory ${prefix} is not allowed.`,
            };
        }
    }
    return { ok: true, canonicalPath: normalized };
}

const idSchema = defineProtocolString({ minLength: 1 });
const nonNegIntSchema = defineProtocolNumber({ integer: true, minimum: 0 });
const settleMsSchema = defineProtocolNumber({ integer: true, minimum: 10, maximum: 300_000 });

export const FolderArrivalSourceConfigV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    machineId: idSchema,
    directoryPath: idSchema,
    settleMs: settleMsSchema.optional(),
}, { policy: 'closed' });

export type FolderArrivalSourceConfigV1 = Readonly<{
    v: 1;
    machineId: string;
    directoryPath: string;
    settleMs?: number;
}>;

export const FolderFileArrivedPayloadV1Schema = defineProtocolObject({
    relativePath: idSchema,
    sizeBytes: nonNegIntSchema,
    arrivedAt: nonNegIntSchema,
    sourceInstanceId: idSchema,
}, { policy: 'closed' });

type FileSnapshot = Readonly<{ sizeBytes: number; mtimeMs: number; fileIdentity?: string }>;

type FolderCheckpointV1 = Readonly<{
    v: 1;
    basis: string;
    directoryPath: string;
    files: Readonly<Record<string, FileSnapshot>>;
    lastObservedAt: number;
}>;

type PendingSettledFile = Readonly<{
    file: FileSnapshot;
    changeTimeNs: string;
    arrivedAt: number;
}>;
type PendingSettledChange = PendingSettledFile | Readonly<{ file: null }>;

type FolderCheckpointCandidate = Readonly<{
    key: string;
    stateKey?: string;
    value: FolderCheckpointV1;
    committedSettled?: ReadonlyArray<readonly [string, PendingSettledChange]>;
}>;

function effectiveSettleMs(source: FolderArrivalSourceConfigV1): number {
    return source.settleMs ?? DEFAULT_FOLDER_SETTLE_MS;
}

function watchStateKey(sourceInstanceId: string, source: FolderArrivalSourceConfigV1): string {
    return createCanonicalJsonSigningInput({
        sourceInstanceId,
        machineId: source.machineId,
        directoryPath: source.directoryPath,
        settleMs: effectiveSettleMs(source),
    });
}

function checkpointKey(stateKey: string): string {
    return `folder-arrival:v1:${computeCanonicalDomainSeparatedDigest('happier.machine.folder.arrival.checkpoint.v1', [stateKey])}`;
}

const SCAN_STAT_CONCURRENCY = 16;

async function readFolderFileInfo(directoryPath: string, name: string): Promise<BigIntStats | null> {
    const info = await lstat(join(directoryPath, name), { bigint: true });
    return info.isFile() ? info : null;
}

function readFileSystemIdentity(info: BigIntStats): string | undefined {
    return info.ino === 0n ? undefined : `${info.dev}:${info.ino}`;
}

function snapshotFile(info: BigIntStats): FileSnapshot {
    const fileIdentity = readFileSystemIdentity(info);
    return {
        sizeBytes: Number(info.size),
        mtimeMs: Number(info.mtimeNs / 1_000_000n),
        ...(fileIdentity === undefined ? {} : { fileIdentity }),
    };
}

function isNewFolderFile(previous: FileSnapshot | undefined, current: FileSnapshot): boolean {
    // Older checkpoints and filesystems without a file ID retain name-based baselining.
    return previous === undefined || Boolean(previous.fileIdentity && current.fileIdentity && previous.fileIdentity !== current.fileIdentity);
}

async function scanDirectorySnapshot(directoryPath: string): Promise<Record<string, FileSnapshot>> {
    const entries = await readdir(directoryPath, { withFileTypes: true });
    // Avoid metadata reads for known non-files. The entry may have changed since readdir.
    const fileEntries = entries.filter((entry) => entry.isFile());
    const snapshot: Record<string, FileSnapshot> = {};
    if (fileEntries.length === 0) return snapshot;
    let nextIndex = 0;
    const workerCount = Math.min(SCAN_STAT_CONCURRENCY, fileEntries.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        for (;;) {
            const index = nextIndex;
            if (index >= fileEntries.length) return;
            nextIndex = index + 1;
            const entry = fileEntries[index]!;
            try {
                const info = await readFolderFileInfo(directoryPath, entry.name);
                if (info) {
                    snapshot[entry.name] = snapshotFile(info);
                }
            } catch {
                // File disappeared before stat; ignore transient entry.
            }
        }
    }));
    return snapshot;
}

function isStoredCheckpoint(value: unknown): value is FolderCheckpointV1 {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as Partial<FolderCheckpointV1>;
    return candidate.v === 1
        && typeof candidate.basis === 'string'
        && typeof candidate.directoryPath === 'string'
        && typeof candidate.files === 'object'
        && candidate.files !== null;
}

/**
 * Native `fs.watch` settled folder file-arrival adapter reusing `checkpointedObserver.ts`.
 *
 * Guarantees:
 * - Zero idle polling (`nextEligibleAt: null`; wakes strictly on native `fs.watch` events).
 * - Explicit initial baseline (pre-existing files emit 0 events).
 * - Write-settle check (emits 1 event only after writes settle for `settleMs`).
 * - Visible `observation_gap` on daemon reconnect after an offline period.
 */
export function createFolderArrivalEventSourceAdapter(
    now: () => number = Date.now,
    watchDirectory: typeof watch = watch,
): PluginCheckpointedEventSourceAdapterV1<FolderArrivalSourceConfigV1, FolderCheckpointCandidate> {
    type LiveWatchState = {
        basis: string;
        directoryPath: string;
        settleMs: number;
        watcher: FSWatcher | null;
        directoryIdentity?: string;
        watcherError: string | null;
        observationGap: boolean;
        /** Retry the observation and its matching baseline together until the checkpoint is saved. */
        pendingCheckpoint: PluginCheckpointedEventAttemptResultV1<FolderCheckpointCandidate> | null;
        settleTimers: Map<string, ReturnType<typeof setTimeout>>;
        settledQueue: Map<string, PendingSettledChange>;
    };

    const liveWatchers = new Map<string, LiveWatchState>();
    let wakeCallback: ((sourceInstanceId?: string) => Promise<void>) | null = null;

    function disposeWatchState(state: LiveWatchState): void {
        for (const timer of state.settleTimers.values()) clearTimeout(timer);
        state.settleTimers.clear();
        // The next watcher starts from a directory scan, which replaces what this one had settled.
        state.settledQueue.clear();
        const watcher = state.watcher;
        state.watcher = null;
        try {
            watcher?.close();
        } catch {
            // Best-effort close on teardown.
        }
    }

    function scheduleSettleCheck(sourceInstanceId: string, state: LiveWatchState, filename: string): void {
        const existingTimer = state.settleTimers.get(filename);
        if (existingTimer) clearTimeout(existingTimer);
        state.settledQueue.delete(filename);

        const timer = setTimeout(() => {
            void (async () => {
                const isCurrent = () => liveWatchers.get(state.basis) === state && state.settleTimers.get(filename) === timer;
                try {
                    if (!isCurrent()) return;
                    const settled = await readFolderFileInfo(state.directoryPath, filename).then(
                        info => ({ kind: 'entry' as const, info }),
                        (error: unknown) => error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'
                            ? { kind: 'entry' as const, info: null } : { kind: 'gap' as const },
                    );
                    if (!isCurrent()) return;
                    state.settleTimers.delete(filename);
                    if (settled.kind === 'gap') {
                        state.settledQueue.delete(filename);
                        state.observationGap = true;
                    } else {
                        const info = settled.info;
                        state.settledQueue.set(filename, info ? {
                            file: snapshotFile(info),
                            changeTimeNs: String(info.ctimeNs),
                            arrivedAt: now(),
                        } : { file: null });
                    }
                    await wakeCallback?.(sourceInstanceId);
                } finally {
                    if (state.settleTimers.get(filename) === timer) state.settleTimers.delete(filename);
                }
            })().catch(() => {});
        }, state.settleMs);
        // Node timers can be unref'd; the browser build types setTimeout as a number.
        const handle: unknown = timer;
        if (typeof handle === 'object' && handle !== null && 'unref' in handle && typeof handle.unref === 'function') handle.unref();
        state.settleTimers.set(filename, timer);
    }

    function attachWatcher(sourceInstanceId: string, state: LiveWatchState): boolean {
        try {
            const watcher = watchDirectory(state.directoryPath, (_eventType, rawFilename) => {
                if (rawFilename === null) {
                    if (!state.observationGap) {
                        state.observationGap = true;
                        void wakeCallback?.(sourceInstanceId).catch(() => {});
                    }
                    return;
                }
                if (typeof rawFilename !== 'string' || !rawFilename || basename(rawFilename) !== rawFilename) return;
                scheduleSettleCheck(sourceInstanceId, state, rawFilename);
            });
            const watcherStopped = () => {
                if (state.watcher !== watcher) return;
                disposeWatchState(state);
                state.watcherError = 'watcher_error';
                void Promise.resolve(wakeCallback?.(sourceInstanceId)).catch(() => {});
            };
            watcher.on('error', watcherStopped);
            watcher.on('close', watcherStopped);
            watcher.unref?.();
            state.watcher = watcher;
            return true;
        } catch {
            disposeWatchState(state);
            state.watcherError = 'watcher_error';
            return false;
        }
    }

    async function ensureNativeWatcher(stateKey: string, sourceInstanceId: string, source: FolderArrivalSourceConfigV1): Promise<{
        state: LiveWatchState;
        newlyAttached: boolean;
        watcherDegraded: boolean;
    }> {
        const directory = await stat(source.directoryPath, { bigint: true }).catch(() => null);
        const state: LiveWatchState = liveWatchers.get(stateKey) ?? {
            basis: stateKey,
            directoryPath: source.directoryPath,
            settleMs: effectiveSettleMs(source),
            watcher: null,
            watcherError: null,
            observationGap: false,
            pendingCheckpoint: null,
            settleTimers: new Map(),
            settledQueue: new Map(),
        };
        liveWatchers.set(stateKey, state);
        if (!directory?.isDirectory()) {
            disposeWatchState(state);
            state.watcherError = 'watcher_error';
            return { state, newlyAttached: false, watcherDegraded: true };
        }

        // A native watcher can stay attached to the old inode after the configured path is replaced.
        const directoryIdentity = readFileSystemIdentity(directory);
        const replaced = state.directoryIdentity !== undefined && directoryIdentity !== undefined
            && state.directoryIdentity !== directoryIdentity;
        if (state.watcher !== null && state.watcherError === null && !replaced) {
            return { state, newlyAttached: false, watcherDegraded: false };
        }

        const hadError = state.watcherError !== null;
        if (state.watcher !== null) disposeWatchState(state);
        state.watcherError = null;
        const attached = attachWatcher(sourceInstanceId, state);
        state.directoryIdentity = directoryIdentity;
        return { state, newlyAttached: attached, watcherDegraded: hadError || !attached };
    }

    function decodeDefinition(definition: PluginCheckpointedEventSourceDefinitionV1): FolderArrivalSourceConfigV1 | null {
        if (definition.eventRef.localId !== FOLDER_FILE_ARRIVED_EVENT) return null;
        const parsed = FolderArrivalSourceConfigV1Schema.safeParse(definition.sourceConfig);
        if (!parsed.success) return null;
        const validated = validateFolderWatchPathV1(parsed.data.directoryPath);
        if (!validated.ok) return null;
        return {
            ...parsed.data,
            directoryPath: validated.canonicalPath,
        };
    }

    return {
        decode: decodeDefinition,
        sourceConfigKey(definition) {
            const decoded = decodeDefinition(definition);
            if (decoded) return watchStateKey(definition.sourceInstanceId, decoded);
        },

        async retire({ context, definitions }) {
            const own = context.materialization;
            const activeKeys = new Set<string>();
            if (own !== undefined) {
                for (const definition of definitions) {
                    if (definition.observationTransport.kind !== 'checkpointedPull') continue;
                    if (!arePluginMachineMaterializationRefsEqual(own, definition.observationTransport.watcherMaterializationRef)) continue;
                    const decoded = decodeDefinition(definition);
                    if (decoded) activeKeys.add(watchStateKey(definition.sourceInstanceId, decoded));
                }
            }
            for (const [key, state] of liveWatchers.entries()) {
                if (!activeKeys.has(key)) {
                    disposeWatchState(state);
                    liveWatchers.delete(key);
                }
            }
            return { complete: true };
        },

        subscribeWake(wake) {
            wakeCallback = wake;
            return {
                dispose() {
                    if (wakeCallback === wake) wakeCallback = null;
                    for (const state of liveWatchers.values()) disposeWatchState(state);
                    liveWatchers.clear();
                },
            };
        },

        async observe({ context, definition, source }) {
            const basis = watchStateKey(definition.sourceInstanceId, source);
            const pending = liveWatchers.get(basis)?.pendingCheckpoint;
            if (pending) {
                return {
                    ...pending,
                    observations: pending.observations.map(observation => ({ ...observation, observedDelta: 0 })),
                };
            }
            // The basis names this Machine, whose id belongs to one Home and Account.
            const key = checkpointKey(basis);
            // A large folder's list doesn't fit into one Account value, so it stays on the Machine that watches.
            const storage = context.services.storage.daemon;
            let retained = await storage.get(key, { signal: context.signal });
            if (retained === null) {
                const legacy = await requireAccountStorage(context, {
                    code: 'folder_arrival_storage_unavailable',
                    message: 'Folder arrival checkpoint storage is unavailable',
                }).kv.get(key, { signal: context.signal });
                if (legacy && !('deleted' in legacy)) retained = legacy.value;
            }
            const stored = isStoredCheckpoint(retained) ? retained : null;

            const { state, newlyAttached, watcherDegraded } = await ensureNativeWatcher(basis, definition.sourceInstanceId, source);
            const observedAt = now();

            if (state.watcher === null) {
                return {
                    observations: [],
                    complete: true,
                    nextEligibleAt: observedAt + 30_000,
                    status: { state: 'attention', code: 'watcher_error' },
                };
            }

            // 1. Explicit initial baseline: capture existing files and emit 0 events.
            if (!stored || stored.basis !== basis) {
                let baselineFiles: Record<string, FileSnapshot>;
                try {
                    baselineFiles = await scanDirectorySnapshot(source.directoryPath);
                } catch {
                    disposeWatchState(state);
                    state.watcherError = 'watcher_error';
                    return {
                        observations: [],
                        complete: true,
                        nextEligibleAt: observedAt + 30_000,
                        status: { state: 'attention', code: 'watcher_error' },
                    };
                }
                return {
                    observations: [],
                    checkpoint: {
                        key,
                        value: {
                            v: 1,
                            basis,
                            directoryPath: source.directoryPath,
                            files: baselineFiles,
                            lastObservedAt: observedAt,
                        },
                    },
                    complete: true,
                    nextEligibleAt: null,
                    ...(watcherDegraded ? { status: { state: 'attention' as const, code: 'watcher_error' } } : {}),
                };
            }

            // Reconcile unknown entries on a gap while preserving pending named arrivals on the live watcher.
            const reconcile = newlyAttached || state.observationGap;
            state.observationGap = false;
            let nextFiles: Map<string, FileSnapshot> | null = null;
            try {
                if (reconcile) {
                    nextFiles = new Map(Object.entries(await scanDirectorySnapshot(source.directoryPath)));
                }
            } catch {
                disposeWatchState(state);
                state.watcherError = 'watcher_error';
                return {
                    observations: [],
                    complete: true,
                    nextEligibleAt: observedAt + 30_000,
                    status: { state: 'attention', code: 'watcher_error' },
                };
            }
            if (nextFiles && !newlyAttached) {
                for (const name of nextFiles.keys()) {
                    if (!state.settleTimers.has(name) && !state.settledQueue.has(name)) continue;
                    // A named observation still needs its previous identity to tell an edit from a replacement.
                    if (Object.hasOwn(stored.files, name)) nextFiles.set(name, stored.files[name]!);
                    else nextFiles.delete(name);
                }
            }
            const missedFiles = nextFiles !== null && [...nextFiles].some(([name, file]) =>
                isNewFolderFile(Object.hasOwn(stored.files, name) ? stored.files[name] : undefined, file));
            const status = missedFiles
                ? { state: 'attention' as const, code: 'observation_gap' }
                : watcherDegraded ? { state: 'attention' as const, code: 'watcher_error' } : undefined;
            const observations: PluginEventObservationV1[] = [];
            let subjectContexts: PluginEventObservationV1['subjectContexts'];
            const committedSettled = newlyAttached ? [] : Array.from(state.settledQueue.entries());
            for (const [relativePath, settled] of committedSettled) {
                const previous = Object.hasOwn(stored.files, relativePath) ? stored.files[relativePath] : undefined;
                if (settled.file === null) {
                    if (previous || nextFiles?.has(relativePath)) {
                        (nextFiles ??= new Map(Object.entries(stored.files))).delete(relativePath);
                    }
                    continue;
                }
                const { file } = settled;
                if (reconcile || previous === undefined || previous.sizeBytes !== file.sizeBytes || previous.mtimeMs !== file.mtimeMs
                    || previous.fileIdentity !== file.fileIdentity) {
                    (nextFiles ??= new Map(Object.entries(stored.files))).set(relativePath, file);
                }
                // Older checkpoints and filesystems without a file ID retain the existing name-based baseline.
                if (!isNewFolderFile(previous, file)) {
                    continue;
                }
                if (subjectContexts === undefined) {
                    const routing = await context.services.actions.getCurrentExecutionRouting?.({ signal: context.signal });
                    context.signal.throwIfAborted();
                    if (!routing) throw new PluginError({ code: 'target_unavailable', message: 'The Folder Watch Machine is unavailable.' });
                    subjectContexts = [{ role: 'context', subject: {
                        kind: 'machine', serverId: routing.serverIdentityId, machineId: routing.machineId,
                    } }];
                }
                const occurrenceId = computeCanonicalDomainSeparatedDigest('happier.machine.folder.file_arrived.v1', [
                    definition.sourceInstanceId,
                    relativePath,
                    String(file.sizeBytes),
                    String(file.mtimeMs),
                    // A later rename-over may reuse an earlier inode with the original size and mtime.
                    ...(file.fileIdentity === undefined ? [] : [file.fileIdentity, settled.changeTimeNs]),
                ]);
                observations.push({
                    eventRef: { pluginId: MACHINE_SERVICES_PLUGIN_ID, localId: FOLDER_FILE_ARRIVED_EVENT },
                    sourceInstanceId: definition.sourceInstanceId,
                    sourceContractVersion: 1,
                    occurrenceId,
                    occurredAt: settled.arrivedAt,
                    observationReceivedAt: settled.arrivedAt,
                    observedDelta: 1,
                    subjectContexts,
                    payload: {
                        relativePath,
                        sizeBytes: file.sizeBytes,
                        arrivedAt: settled.arrivedAt,
                        sourceInstanceId: definition.sourceInstanceId,
                    },
                });
            }

            if (nextFiles === null && observations.length === 0) {
                for (const [relativePath, settled] of committedSettled) {
                    if (state.settledQueue.get(relativePath) === settled) {
                        state.settledQueue.delete(relativePath);
                    }
                }
                return {
                    observations,
                    complete: true,
                    nextEligibleAt: null,
                    ...(status ? { status } : {}),
                };
            }

            const result: PluginCheckpointedEventAttemptResultV1<FolderCheckpointCandidate> = {
                observations,
                checkpoint: {
                    key,
                    stateKey: basis,
                    value: {
                        v: 1,
                        basis,
                        directoryPath: source.directoryPath,
                        files: nextFiles === null ? stored.files : Object.fromEntries(nextFiles),
                        lastObservedAt: observedAt,
                    },
                    committedSettled,
                },
                complete: true,
                nextEligibleAt: null,
                ...(status ? { status } : {}),
            };
            if (observations.length > 0 || missedFiles) state.pendingCheckpoint = result;
            return result;
        },

        async save({ context, definition, source, checkpoint }) {
            await context.services.storage.daemon.set(checkpoint.key, checkpoint.value, { signal: context.signal });
            const state = liveWatchers.get(checkpoint.stateKey ?? watchStateKey(definition.sourceInstanceId, source));
            if (!state) return;
            const wasPending = state.pendingCheckpoint?.checkpoint === checkpoint;
            if (wasPending) state.pendingCheckpoint = null;
            for (const [relativePath, committed] of checkpoint.committedSettled ?? []) {
                if (state.settledQueue.get(relativePath) === committed) {
                    state.settledQueue.delete(relativePath);
                }
            }
            // A native wake may already have been consumed replaying the previous observation.
            if (wasPending && (state.settledQueue.size > 0 || state.observationGap || state.watcher === null)) {
                void wakeCallback?.(definition.sourceInstanceId).catch(() => {});
            }
        },

        retryAt({ now: currentNow }) {
            return currentNow + 30_000;
        },
    };
}

export async function runFolderArrivalObserver(context: BackgroundServiceContext): Promise<void> {
    await runCheckpointedPluginEventObserverV1({
        context,
        source: createFolderArrivalEventSourceAdapter(),
    });
}

/** A setup result takes at most 256 characters as label; the end of a long path names the folder. */
function labelForDirectory(directoryPath: string): string {
    const characters = Array.from(directoryPath.normalize('NFC'));
    return characters.length > 256 ? `…${characters.slice(-255).join('')}` : characters.join('');
}

export const folderArrivalEventActions = {
    [FOLDER_WATCH_SETUP_ACTION_ID]: {
        title: { key: 'plugins.machineServices.text.watchLocalFolderForArrivedFiles', fallback: 'Watch local folder for arrived files' },
        execution: { target: 'daemon' as const },
        scopes: ['global', 'machine'] as const,
        surfaces: ['plugin', 'ui', 'cli', 'agent', 'mcp'] as const,
        dangerLevel: 'safe' as const,
        inputSchema: FolderArrivalSourceConfigV1Schema,
        resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, FolderArrivalSourceConfigV1Schema.jsonSchema),
        async run(input: unknown, context: PluginInvocationContext) {
            const parsed = FolderArrivalSourceConfigV1Schema.parse(input);
            if (parsed.machineId !== context.chosenMachine?.machineId) {
                throw new PluginError({
                    code: 'folder_machine_mismatch',
                    message: 'Choose a folder on the Machine running Folder Watch setup.',
                });
            }
            const validated = validateFolderWatchPathV1(parsed.directoryPath);
            if (!validated.ok) {
                throw new PluginError({ code: validated.code, message: validated.message });
            }
            const canonicalPath = await realpath(validated.canonicalPath).catch(() => undefined);
            const directory = canonicalPath === undefined ? undefined : await stat(canonicalPath).catch(() => undefined);
            if (canonicalPath === undefined || !directory?.isDirectory()) {
                throw new PluginError({
                    code: 'invalid_folder_path',
                    message: 'Choose an existing, accessible folder on this Machine.',
                });
            }
            const systemPath = process.platform === 'darwin' && canonicalPath.startsWith('/private/')
                ? canonicalPath.slice('/private'.length)
                : canonicalPath;
            const resolved = validateFolderWatchPathV1(systemPath);
            if (!resolved.ok) {
                throw new PluginError({ code: resolved.code, message: resolved.message });
            }
            const sourceConfig: FolderArrivalSourceConfigV1 = {
                v: 1,
                machineId: parsed.machineId,
                directoryPath: canonicalPath,
                ...(parsed.settleMs !== undefined ? { settleMs: parsed.settleMs } : {}),
            };
            const sourceInstanceId = `folder:${computeCanonicalDomainSeparatedDigest('happier.machine.folder.source.v1', [
                sourceConfig.machineId,
                sourceConfig.directoryPath,
            ])}`;
            return {
                v: 1 as const,
                sourceInstanceId,
                sourceContractVersion: 1,
                sourceConfig,
                displayLabel: labelForDirectory(sourceConfig.directoryPath),
            };
        },
    },
};

export const folderArrivalEvents = {
    [FOLDER_FILE_ARRIVED_EVENT]: {
        declaration: {
            kind: 'event' as const,
            title: { key: 'machineServices.events.folderFileArrived.title', fallback: 'File arrived in folder' },
            description: {
                key: 'machineServices.events.folderFileArrived.description',
                fallback: 'A watched folder received a file that finished writing.',
            },
            payloadSchema: FolderFileArrivedPayloadV1Schema.jsonSchema,
            automation: {
                v: 1 as const,
                eligible: true as const,
                subjectKinds: ['machine' as const],
                source: {
                    sourceContractVersion: 1,
                    supportedObservationTransports: ['checkpointedPull' as const],
                    sourceConfigSchema: FolderArrivalSourceConfigV1Schema.jsonSchema,
                    setupActionRef: { pluginId: MACHINE_SERVICES_PLUGIN_ID, localId: FOLDER_WATCH_SETUP_ACTION_ID },
                },
            },
        },
    },
};

export const folderArrivalEventBackgroundServices = [
    {
        declaration: {
            id: 'folder-arrival-observer',
            title: 'Watched folder file arrivals',
            placement: 'daemon' as const,
        },
        runner: runFolderArrivalObserver,
    },
];
