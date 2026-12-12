import { watch, type BigIntStats, type FSWatcher } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';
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

type FolderCheckpointCandidate = Readonly<{
    key: string;
    stateKey?: string;
    expectedVersion: number | 'absent';
    value: FolderCheckpointV1;
    committedSettled?: ReadonlyArray<readonly [string, PendingSettledFile]>;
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

function snapshotFile(info: BigIntStats): FileSnapshot {
    return {
        sizeBytes: Number(info.size),
        mtimeMs: Number(info.mtimeNs / 1_000_000n),
        ...(info.ino === 0n ? {} : { fileIdentity: `${info.dev}:${info.ino}` }),
    };
}

async function scanDirectorySnapshot(directoryPath: string): Promise<Record<string, FileSnapshot>> {
    const entries = await readdir(directoryPath, { withFileTypes: true });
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
                const info = await stat(join(directoryPath, entry.name), { bigint: true });
                if (info.isFile()) {
                    snapshot[entry.name] = snapshotFile(info);
                }
            } catch {
                // File disappeared before stat; ignore transient entry.
            }
        }
    }));
    return snapshot;
}

function sameFileSnapshotMap(
    a: Readonly<Record<string, FileSnapshot>>,
    b: Readonly<Record<string, FileSnapshot>>,
): boolean {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
        const av = a[key];
        const bv = b[key];
        if (!av || !bv || av.sizeBytes !== bv.sizeBytes || av.mtimeMs !== bv.mtimeMs || av.fileIdentity !== bv.fileIdentity) return false;
    }
    return true;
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
        watcherError: string | null;
        observationGap: boolean;
        settleTimers: Map<string, ReturnType<typeof setTimeout>>;
        settledQueue: Map<string, PendingSettledFile>;
        emittedSettled: WeakSet<PendingSettledFile>;
    };

    const liveWatchers = new Map<string, LiveWatchState>();
    let wakeCallback: ((sourceInstanceId?: string) => Promise<void>) | null = null;

    function disposeWatchState(state: LiveWatchState): void {
        for (const timer of state.settleTimers.values()) clearTimeout(timer);
        state.settleTimers.clear();
        try {
            state.watcher?.close();
        } catch {
            // Best-effort close on teardown.
        }
        state.watcher = null;
    }

    function scheduleSettleCheck(sourceInstanceId: string, state: LiveWatchState, filename: string): void {
        const existingTimer = state.settleTimers.get(filename);
        if (existingTimer) clearTimeout(existingTimer);

        const fullPath = join(state.directoryPath, filename);
        const timer = setTimeout(() => {
            void (async () => {
                try {
                    if (liveWatchers.get(state.basis) !== state) return;
                    const firstStat = await stat(fullPath, { bigint: true });
                    if (liveWatchers.get(state.basis) !== state || state.settleTimers.get(filename) !== timer) return;
                    if (!firstStat.isFile()) {
                        state.settledQueue.delete(filename);
                        await wakeCallback?.(sourceInstanceId);
                        return;
                    }
                    state.settledQueue.set(filename, {
                        file: snapshotFile(firstStat),
                        changeTimeNs: String(firstStat.ctimeNs),
                        arrivedAt: now(),
                    });
                    await wakeCallback?.(sourceInstanceId);
                } catch {
                    if (liveWatchers.get(state.basis) !== state || state.settleTimers.get(filename) !== timer) return;
                    // File was removed or renamed before settling; wake observer so steady-state
                    // observation prunes deleted files from checkpoint.value.files.
                    state.settledQueue.delete(filename);
                    await wakeCallback?.(sourceInstanceId);
                } finally {
                    if (state.settleTimers.get(filename) === timer) state.settleTimers.delete(filename);
                }
            })();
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
                if (typeof rawFilename !== 'string' || !rawFilename || rawFilename.includes('/') || rawFilename.includes('\\')) return;
                scheduleSettleCheck(sourceInstanceId, state, rawFilename);
            });
            watcher.on('error', () => {
                disposeWatchState(state);
                state.watcherError = 'watcher_error';
                void Promise.resolve(wakeCallback?.(sourceInstanceId)).catch(() => {});
            });
            watcher.unref?.();
            state.watcher = watcher;
            return true;
        } catch {
            disposeWatchState(state);
            state.watcherError = 'watcher_error';
            return false;
        }
    }

    function ensureNativeWatcher(stateKey: string, sourceInstanceId: string, source: FolderArrivalSourceConfigV1): {
        state: LiveWatchState;
        newlyAttached: boolean;
        watcherDegraded: boolean;
    } {
        const existing = liveWatchers.get(stateKey);
        if (existing && existing.basis === stateKey) {
            if (existing.watcher !== null && existing.watcherError === null) {
                return { state: existing, newlyAttached: false, watcherDegraded: false };
            }
            const hadError = existing.watcherError !== null;
            existing.watcherError = null;
            const attached = attachWatcher(sourceInstanceId, existing);
            return { state: existing, newlyAttached: attached, watcherDegraded: hadError || !attached };
        }
        if (existing) disposeWatchState(existing);

        const state: LiveWatchState = {
            basis: stateKey,
            directoryPath: source.directoryPath,
            settleMs: effectiveSettleMs(source),
            watcher: null,
            watcherError: null,
            observationGap: false,
            settleTimers: new Map(),
            settledQueue: new Map(),
            emittedSettled: new WeakSet(),
        };
        const attached = attachWatcher(sourceInstanceId, state);
        liveWatchers.set(stateKey, state);
        return { state, newlyAttached: attached, watcherDegraded: !attached };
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
            const storage = requireAccountStorage(context, {
                code: 'folder_arrival_storage_unavailable',
                message: 'Folder arrival checkpoint storage is unavailable',
            }).kv;
            const basis = watchStateKey(definition.sourceInstanceId, source);
            const key = checkpointKey(basis);
            const retained = await storage.get(key, { signal: context.signal });
            const stored = retained && !('deleted' in retained) && isStoredCheckpoint(retained.value)
                ? retained.value
                : null;
            const expectedVersion: number | 'absent' = retained?.version ?? 'absent';

            const { state, newlyAttached, watcherDegraded } = ensureNativeWatcher(basis, definition.sourceInstanceId, source);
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
                        expectedVersion,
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
            const status = watcherDegraded
                ? { state: 'attention' as const, code: 'watcher_error' }
                : reconcile ? { state: 'attention' as const, code: 'observation_gap' } : undefined;
            let baselineFiles = stored.files;
            let presentEntries: Set<string>;
            try {
                if (reconcile) {
                    baselineFiles = await scanDirectorySnapshot(source.directoryPath);
                    presentEntries = new Set(Object.keys(baselineFiles));
                } else {
                    presentEntries = new Set(await readdir(source.directoryPath));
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
            const nextFiles: Record<string, FileSnapshot> = {};
            for (const [name, snap] of Object.entries(baselineFiles)) {
                if (!presentEntries.has(name)) continue;
                if (reconcile && !newlyAttached && (state.settleTimers.has(name) || state.settledQueue.has(name))) {
                    // A named observation still needs its previous identity to tell an edit from a replacement.
                    if (Object.hasOwn(stored.files, name)) nextFiles[name] = stored.files[name]!;
                    continue;
                }
                nextFiles[name] = snap;
            }
            const observations: PluginEventObservationV1[] = [];
            const committedSettled = newlyAttached ? [] : Array.from(state.settledQueue.entries());
            for (const [relativePath, settled] of committedSettled) {
                const previous = Object.hasOwn(stored.files, relativePath) ? stored.files[relativePath] : undefined;
                const { file } = settled;
                if (presentEntries.has(relativePath)) {
                    nextFiles[relativePath] = file;
                }
                // Older checkpoints and filesystems without a file ID retain the existing name-based baseline.
                if (previous && (!previous.fileIdentity || !file.fileIdentity || previous.fileIdentity === file.fileIdentity)) {
                    continue;
                }
                const occurrenceId = computeCanonicalDomainSeparatedDigest('happier.machine.folder.file_arrived.v1', [
                    definition.sourceInstanceId,
                    relativePath,
                    String(file.sizeBytes),
                    String(file.mtimeMs),
                    // A later rename-over may reuse an earlier inode with the original size and mtime.
                    ...(file.fileIdentity === undefined ? [] : [file.fileIdentity, settled.changeTimeNs]),
                ]);
                const observedDelta: 0 | 1 = state.emittedSettled.has(settled) ? 0 : 1;
                state.emittedSettled.add(settled);
                observations.push({
                    eventRef: { pluginId: MACHINE_SERVICES_PLUGIN_ID, localId: FOLDER_FILE_ARRIVED_EVENT },
                    sourceInstanceId: definition.sourceInstanceId,
                    sourceContractVersion: 1,
                    occurrenceId,
                    occurredAt: settled.arrivedAt,
                    observationReceivedAt: settled.arrivedAt,
                    observedDelta,
                    payload: {
                        relativePath,
                        sizeBytes: file.sizeBytes,
                        arrivedAt: settled.arrivedAt,
                        sourceInstanceId: definition.sourceInstanceId,
                    },
                });
            }

            if (!reconcile && observations.length === 0 && sameFileSnapshotMap(stored.files, nextFiles)) {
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

            return {
                observations,
                checkpoint: {
                    key,
                    stateKey: basis,
                    expectedVersion,
                    value: {
                        v: 1,
                        basis,
                        directoryPath: source.directoryPath,
                        files: nextFiles,
                        lastObservedAt: observedAt,
                    },
                    committedSettled,
                },
                complete: true,
                nextEligibleAt: null,
                ...(status ? { status } : {}),
            };
        },

        async save({ context, definition, source, checkpoint }) {
            const storage = requireAccountStorage(context, {
                code: 'folder_arrival_storage_unavailable',
                message: 'Folder arrival checkpoint storage is unavailable',
            }).kv;
            await storage.set(checkpoint.key, checkpoint.value, {
                signal: context.signal,
                ...(checkpoint.expectedVersion === 'absent'
                    ? { expectedVersion: 0 }
                    : { expectedVersion: checkpoint.expectedVersion }),
            });
            if (checkpoint.committedSettled && checkpoint.committedSettled.length > 0) {
                const state = liveWatchers.get(checkpoint.stateKey ?? watchStateKey(definition.sourceInstanceId, source));
                if (state) {
                    for (const [relativePath, committed] of checkpoint.committedSettled) {
                        if (state.settledQueue.get(relativePath) === committed) {
                            state.settledQueue.delete(relativePath);
                        }
                    }
                }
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

export const folderArrivalEventActions = {
    [FOLDER_WATCH_SETUP_ACTION_ID]: {
        title: 'Watch local folder for arrived files',
        execution: { target: 'daemon' as const },
        scopes: ['global', 'machine'] as const,
        surfaces: ['plugin', 'ui', 'cli', 'agent', 'mcp'] as const,
        dangerLevel: 'safe' as const,
        inputSchema: FolderArrivalSourceConfigV1Schema,
        resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, FolderArrivalSourceConfigV1Schema.jsonSchema),
        async run(input: unknown, _context: PluginInvocationContext) {
            const parsed = FolderArrivalSourceConfigV1Schema.parse(input);
            const validated = validateFolderWatchPathV1(parsed.directoryPath);
            if (!validated.ok) {
                throw new PluginError({ code: validated.code, message: validated.message });
            }
            const sourceConfig: FolderArrivalSourceConfigV1 = {
                v: 1,
                machineId: parsed.machineId,
                directoryPath: validated.canonicalPath,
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
                displayLabel: sourceConfig.directoryPath,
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
                fallback: 'A newly written file settled in a watched folder on this Machine.',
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
