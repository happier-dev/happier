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
import type { PluginActionReadObserver } from '@happier-dev/plugin-sdk/actions';
import type { PluginDynamicResourceRuntime } from '@happier-dev/plugin-sdk/resources';
import { parsePlainJsonValue } from '@happier-dev/plugin-sdk/validation';
import {
    createPluginEventAutomationSetupResultV1JsonSchema,
    FOLDER_FILE_ARRIVED_EVENT_REF_V1,
    FOLDER_PENDING_READ_ACTION_REF_V1,
    FOLDER_PENDING_RESOURCE_REF_V1,
    FolderPendingReadResultV1ProtocolSchema,
    isFolderFileArrivedEventRefV1,
    type FolderPendingReadResultV1,
    type PluginEventObservationV1,
} from '@happier-dev/plugin-sdk/events';
import {
    defineProtocolLiteral,
    defineProtocolNumber,
    defineProtocolObject,
    defineProtocolString,
} from '@happier-dev/plugin-sdk/protocol';
import {
    readCheckpointedPluginEventSourcesV1,
    runCheckpointedPluginEventObserverV1,
    type BackgroundServiceContext,
    type PluginCheckpointedEventAttemptResultV1,
    type PluginCheckpointedEventSourceAdapterV1,
    type PluginCheckpointedEventSourceDefinitionV1,
} from '@happier-dev/plugin-sdk/background-services';
import { MACHINE_SERVICES_PLUGIN_ID } from './healthSetup.js';

export const FOLDER_FILE_ARRIVED_EVENT = FOLDER_FILE_ARRIVED_EVENT_REF_V1.localId;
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
    settleMs: settleMsSchema.optional(),
}, { policy: 'closed' });

type FileSnapshot = Readonly<{
    sizeBytes: number;
    mtimeMs: number;
    fileIdentity?: string;
    birthTimeNs?: string;
}>;

type FolderWatchDefinitions = readonly PluginCheckpointedEventSourceDefinitionV1[];
type FolderRecipients = ReadonlyMap<string, PluginCheckpointedEventSourceDefinitionV1>;

function folderRecipientKey({ automationId, triggerId, triggerRevision, sourceSelectorId }: PluginCheckpointedEventSourceDefinitionV1): string {
    return JSON.stringify([automationId, triggerId, triggerRevision, sourceSelectorId]);
}
/** An edited trigger is still the same one: it lived through a gap that began before the edit. */
function folderTriggerKey({ automationId, triggerId }: PluginCheckpointedEventSourceDefinitionV1): string {
    return JSON.stringify([automationId, triggerId]);
}
type FolderReadContext = Pick<PluginInvocationContext, 'chosenMachine' | 'signal'>;
type FolderWatcherRef = NonNullable<BackgroundServiceContext['materialization']>;
type FolderArrivalAdapter = PluginCheckpointedEventSourceAdapterV1<FolderArrivalSourceConfigV1, FolderCheckpointCandidate> & Readonly<{
    readPending(context: FolderReadContext, definitions: FolderWatchDefinitions): Promise<FolderPendingReadResultV1>;
    observePending(context: FolderReadContext, definitions: FolderWatchDefinitions, invalidate: () => void): { dispose(): void };
}>;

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
    renamed: boolean;
    arrivedAt: number;
    recipients: FolderRecipients;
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
    const info = await lstat(join(directoryPath, name), { bigint: true }).catch((error: unknown) => {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
        throw error;
    });
    return info?.isFile() ? info : null;
}

function readFileSystemIdentity(info: BigIntStats): string | undefined {
    return info.ino === 0n ? undefined : `${info.dev}:${info.ino}`;
}

function snapshotFile(info: BigIntStats): FileSnapshot {
    const fileIdentity = readFileSystemIdentity(info);
    // On Linux a new file's birth time normally equals ctime. Keep that value
    // for comparison, where the native rename hint can corroborate it.
    const birthTimeNs = info.birthtimeNs !== 0n && (process.platform === 'linux' || info.birthtimeNs !== info.ctimeNs)
        ? String(info.birthtimeNs)
        : undefined;
    return {
        sizeBytes: Number(info.size),
        mtimeMs: Number(info.mtimeNs / 1_000_000n),
        ...(fileIdentity === undefined ? {} : { fileIdentity }),
        ...(birthTimeNs === undefined ? {} : { birthTimeNs }),
    };
}

function isNewFolderFile(
    previous: FileSnapshot | undefined,
    current: FileSnapshot,
    changeTimeNs?: string,
    renamed = false,
): boolean {
    return previous === undefined
        || (previous.fileIdentity !== undefined && current.fileIdentity !== undefined && previous.fileIdentity !== current.fileIdentity)
        // Node can fall back to ctime. Live admission needs corroboration; a scan only reports a possible gap.
        || (previous.birthTimeNs !== undefined && current.birthTimeNs !== undefined
            && current.birthTimeNs !== previous.birthTimeNs
            && (renamed || current.birthTimeNs !== changeTimeNs));
}

async function scanDirectorySnapshot(directoryPath: string, previousFiles?: FolderCheckpointV1['files']): Promise<{
    files: Record<string, FileSnapshot>;
    arrivals: Set<string>;
}> {
    const entries = await readdir(directoryPath, { withFileTypes: true });
    // Avoid metadata reads for known non-files. The entry may have changed since readdir.
    const fileEntries = entries.filter((entry) => entry.isFile());
    const files: Record<string, FileSnapshot> = Object.create(null);
    const arrivals = new Set<string>();
    if (fileEntries.length === 0) return { files, arrivals };
    let nextIndex = 0;
    const workerCount = Math.min(SCAN_STAT_CONCURRENCY, fileEntries.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        for (;;) {
            const index = nextIndex;
            if (index >= fileEntries.length) return;
            nextIndex = index + 1;
            const entry = fileEntries[index]!;
            const info = await readFolderFileInfo(directoryPath, entry.name);
            if (info) {
                const file = snapshotFile(info);
                files[entry.name] = file;
                if (previousFiles && isNewFolderFile(
                    Object.hasOwn(previousFiles, entry.name) ? previousFiles[entry.name] : undefined, file,
                )) {
                    arrivals.add(entry.name);
                }
            }
        }
    }));
    return { files, arrivals };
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
 * - Write-settle check (emits 1 event only after the file's size and time stayed the same for `settleMs`).
 * - Visible `observation_gap` on daemon reconnect after an offline period.
 */
export function createFolderArrivalEventSourceAdapter(
    now: () => number = Date.now,
    watchDirectory: typeof watch = watch,
): FolderArrivalAdapter {
    type PendingFile = {
        timer?: ReturnType<typeof setTimeout>;
        /** The file as it was after the last notification; it has to be the same once the settle interval is over. */
        sample?: Promise<BigIntStats | null>;
        sampling?: boolean;
        writeOrder: number;
        renamed: boolean;
        recipients: FolderRecipients;
        previouslySettled?: PendingSettledFile;
    };
    type FolderRefresh = { lastAt: number; watchKeys: Set<string> };
    type LiveWatchState = {
        basis: string;
        directoryPath: string;
        settleMs: number;
        watcher: FSWatcher | null;
        directoryIdentity?: string;
        watcherError: string | null;
        observationGap: boolean;
        /** Attaching ends a time in which a saved watch was lost; not so right after its last trigger was turned on again. */
        attachEndsGap: boolean;
        recipients: FolderRecipients;
        /** The triggers that were watching when the latest gap was found and have stayed since. */
        gapTriggers: Set<string>;
        /** Retry the observation and its matching baseline together until the checkpoint is saved. */
        pendingCheckpoint: PluginCheckpointedEventAttemptResultV1<FolderCheckpointCandidate> | null;
        baselineFiles?: FolderCheckpointV1['files'];
        settleTimers: Map<string, PendingFile>;
        folderRefresh: FolderRefresh;
        settledQueue: Map<string, PendingSettledChange>;
    };

    const liveWatchers = new Map<string, LiveWatchState>();
    const pendingListeners = new Map<string, Set<() => void>>();
    const folderRefreshes = new Map<string, FolderRefresh>();
    /** Watches whose last trigger was turned off in this service: nobody expected them to watch. */
    const turnedOff = new Set<string>();
    let writeOrder = 0;
    let wakeCallback: ((sourceInstanceId?: string) => Promise<void>) | null = null;

    function invalidatePending(state: LiveWatchState): void {
        for (const listener of pendingListeners.get(state.basis) ?? []) listener();
    }

    function disposeWatchState(state: LiveWatchState): void {
        const hadPending = state.settleTimers.size > 0;
        for (const pending of state.settleTimers.values()) clearTimeout(pending.timer);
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
        if (hadPending) invalidatePending(state);
    }

    /** One read at a time: a write reported meanwhile makes it read once more, however many there were. */
    function sampleFile(state: LiveWatchState, filename: string, pending: PendingFile): void {
        if (pending.sampling) return;
        pending.sampling = true;
        pending.sample = (async () => {
            for (;;) {
                const sampledWrite = pending.writeOrder;
                const info = await readFolderFileInfo(state.directoryPath, filename).catch(() => null);
                if (pending.writeOrder === sampledWrite || state.settleTimers.get(filename) !== pending) {
                    pending.sampling = false;
                    return info;
                }
            }
        })();
    }

    function startSettleTimer(sourceInstanceId: string, state: LiveWatchState, filename: string, pendingFile: PendingFile): void {
        clearTimeout(pendingFile.timer);
        const timer = setTimeout(() => {
            void (async () => {
                const currentPending = () => {
                    const pending = state.settleTimers.get(filename);
                    return liveWatchers.get(state.basis) === state && pending?.timer === timer ? pending : undefined;
                };
                try {
                    const sampled = await currentPending()?.sample;
                    if (!currentPending()) return;
                    const settled = await readFolderFileInfo(state.directoryPath, filename).then(
                        info => ({ kind: 'entry' as const, info }),
                        () => ({ kind: 'gap' as const }),
                    );
                    const pending = currentPending();
                    if (!pending) return;
                    if (settled.kind === 'entry' && settled.info
                        && (settled.info.size !== sampled?.size || settled.info.mtimeNs !== sampled?.mtimeNs)) {
                        // Still being written, although no notification said so: the same arrival waits another interval.
                        pending.sample = Promise.resolve(settled.info);
                        startSettleTimer(sourceInstanceId, state, filename, pending);
                        return;
                    }
                    state.settleTimers.delete(filename);
                    if (settled.kind === 'gap') {
                        state.settledQueue.delete(filename);
                        state.observationGap = true;
                    } else if (settled.info === null) {
                        state.settledQueue.set(filename, { file: null });
                    } else {
                        const file = snapshotFile(settled.info);
                        const changeTimeNs = String(settled.info.ctimeNs);
                        const previous = pending.previouslySettled;
                        // A write to a queued file keeps its original audience, while replacement gets its own.
                        const sameArrival = previous && !isNewFolderFile(previous.file, file, changeTimeNs, pending.renamed)
                            ? previous : undefined;
                        state.settledQueue.set(filename, {
                            file,
                            changeTimeNs,
                            renamed: pending.renamed || sameArrival?.renamed === true,
                            arrivedAt: sameArrival?.arrivedAt ?? now(),
                            recipients: sameArrival?.recipients ?? pending.recipients,
                        });
                    }
                    invalidatePending(state);
                    await wakeCallback?.(sourceInstanceId);
                } finally {
                    if (state.settleTimers.get(filename)?.timer === timer) {
                        state.settleTimers.delete(filename);
                        invalidatePending(state);
                    }
                }
            })().catch(() => {});
        }, state.settleMs);
        // Node timers can be unref'd; the browser build types setTimeout as a number.
        const handle: unknown = timer;
        if (typeof handle === 'object' && handle !== null && 'unref' in handle && typeof handle.unref === 'function') handle.unref();
        pendingFile.timer = timer;
    }

    function scheduleSettleCheck(sourceInstanceId: string, state: LiveWatchState, filename: string, renamed: boolean): void {
        const existing = state.settleTimers.get(filename);
        const previouslySettled = state.settledQueue.get(filename);
        state.settledQueue.delete(filename);

        const pending: PendingFile = existing ?? {
            writeOrder: 0, renamed, recipients: state.recipients,
            ...(previouslySettled?.file ? { previouslySettled } : {}),
        };
        pending.writeOrder = ++writeOrder;
        state.settleTimers.set(filename, pending);
        startSettleTimer(sourceInstanceId, state, filename, pending);
        sampleFile(state, filename, pending);
        if (!existing) {
            invalidatePending(state);
            return;
        }
        if (renamed) {
            // A rename can replace a pending file. Retain the audience of that notice;
            // the settle-time identity check keeps the original audience for a queued file's edits.
            existing.renamed = true;
            existing.recipients = state.recipients;
        }
        const writtenAt = now();
        const folder = state.folderRefresh;
        if (writtenAt - folder.lastAt >= 1_000) {
            folder.lastAt = writtenAt;
            const listeners = new Set<() => void>();
            for (const key of folder.watchKeys) {
                for (const listener of pendingListeners.get(key) ?? []) listeners.add(listener);
            }
            for (const listener of listeners) listener();
        }
    }

    function attachWatcher(sourceInstanceId: string, state: LiveWatchState): boolean {
        try {
            const watcher = watchDirectory(state.directoryPath, (eventType, rawFilename) => {
                if (rawFilename === null) {
                    if (!state.observationGap) {
                        state.observationGap = true;
                        void wakeCallback?.(sourceInstanceId).catch(() => {});
                    }
                    return;
                }
                if (typeof rawFilename !== 'string' || !rawFilename || basename(rawFilename) !== rawFilename) return;
                scheduleSettleCheck(sourceInstanceId, state, rawFilename, eventType === 'rename');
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

    async function ensureNativeWatcher(
        stateKey: string, sourceInstanceId: string, source: FolderArrivalSourceConfigV1, definitions: FolderWatchDefinitions,
    ): Promise<{
        state: LiveWatchState;
        newlyAttached: boolean;
        watcherDegraded: boolean;
    }> {
        const directory = await stat(source.directoryPath, { bigint: true }).catch(() => null);
        const folderRefresh = folderRefreshes.get(source.directoryPath) ?? { lastAt: -Infinity, watchKeys: new Set<string>() };
        folderRefresh.watchKeys.add(stateKey);
        folderRefreshes.set(source.directoryPath, folderRefresh);
        const state: LiveWatchState = liveWatchers.get(stateKey) ?? {
            basis: stateKey,
            directoryPath: source.directoryPath,
            settleMs: effectiveSettleMs(source),
            watcher: null,
            watcherError: null,
            observationGap: false,
            attachEndsGap: !turnedOff.delete(stateKey),
            recipients: new Map(definitions.map(definition => [folderRecipientKey(definition), definition])),
            gapTriggers: new Set(),
            pendingCheckpoint: null,
            settleTimers: new Map(),
            folderRefresh,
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

    async function routePendingObservations(
        context: BackgroundServiceContext,
        state: LiveWatchState,
        attempt: PluginCheckpointedEventAttemptResultV1<FolderCheckpointCandidate>,
    ): Promise<PluginCheckpointedEventAttemptResultV1<FolderCheckpointCandidate>> {
        const routing = await context.services.actions.getCurrentExecutionRouting?.({ signal: context.signal });
        context.signal.throwIfAborted();
        if (!routing) throw new PluginError({ code: 'target_unavailable', message: 'The Folder Watch Machine is unavailable.' });
        const subjectContexts: PluginEventObservationV1['subjectContexts'] = [{ role: 'context', subject: {
            kind: 'machine', serverId: routing.serverIdentityId, machineId: routing.machineId,
        } }];
        const routed = { ...attempt, observations: attempt.observations.map(observation => ({ ...observation, subjectContexts })) };
        state.pendingCheckpoint = routed;
        return routed;
    }

    function decodeDefinition(definition: PluginCheckpointedEventSourceDefinitionV1): FolderArrivalSourceConfigV1 | null {
        if (!isFolderFileArrivedEventRefV1(definition.eventRef)) return null;
        const parsed = FolderArrivalSourceConfigV1Schema.safeParse(definition.sourceConfig);
        if (!parsed.success) return null;
        const validated = validateFolderWatchPathV1(parsed.data.directoryPath);
        if (!validated.ok) return null;
        return {
            ...parsed.data,
            directoryPath: validated.canonicalPath,
        };
    }

    function* watchDefinitions(definitions: FolderWatchDefinitions, includes: (ref: FolderWatcherRef) => boolean) {
        for (const definition of definitions) {
            if (definition.observationTransport.kind !== 'checkpointedPull') continue;
            if (!includes(definition.observationTransport.watcherMaterializationRef)) continue;
            const source = decodeDefinition(definition);
            if (source) yield [watchStateKey(definition.sourceInstanceId, source), definition] as const;
        }
    }

    function watchKeys(definitions: FolderWatchDefinitions, includes: (ref: FolderWatcherRef) => boolean): Map<string, string> {
        return new Map(Array.from(watchDefinitions(definitions, includes), ([key, definition]) => [key, definition.sourceInstanceId]));
    }

    return {
        decode: decodeDefinition,
        sourceConfigKey(definition) {
            const decoded = decodeDefinition(definition);
            if (decoded) return watchStateKey(definition.sourceInstanceId, decoded);
        },

        async readPending(context, definitions) {
            const limit = 20;
            type PendingWatch = {
                state: LiveWatchState;
                sourceInstanceId: string;
                pending: PendingFile;
                previous: FileSnapshot | undefined;
            };
            const candidatesByPath = new Map<string, {
                directoryPath: string;
                relativePath: string;
                watches: PendingWatch[];
            }>();
            for (const [key, sourceInstanceId] of watchKeys(definitions, ref => ref.machineId === context.chosenMachine?.machineId)) {
                const state = liveWatchers.get(key);
                const baseline = state?.baselineFiles;
                if (!baseline) continue;
                for (const [relativePath, pending] of state.settleTimers) {
                    const previous = Object.hasOwn(baseline, relativePath) ? baseline[relativePath] : undefined;
                    // A change to a known name is an edit. A rename can replace that name with a new file.
                    if (previous && !pending.renamed) continue;
                    const path = join(state.directoryPath, relativePath);
                    const candidate = candidatesByPath.get(path) ?? { directoryPath: state.directoryPath, relativePath, watches: [] };
                    candidate.watches.push({ state, sourceInstanceId, pending, previous });
                    candidatesByPath.set(path, candidate);
                }
            }

            context.signal.throwIfAborted();
            const candidates = [...candidatesByPath.values()];
            const pendingFiles: Array<{
                writeOrder: number;
                file: Omit<FolderPendingReadResultV1['files'][number], 'previewId'>;
            }> = [];
            for (let offset = 0; offset < candidates.length; offset += SCAN_STAT_CONCURRENCY) {
                const batch = candidates.slice(offset, offset + SCAN_STAT_CONCURRENCY);
                const metadata = await Promise.all(batch.map(({ directoryPath, relativePath }) =>
                    readFolderFileInfo(directoryPath, relativePath).catch(() => null)));
                context.signal.throwIfAborted();
                for (const [index, { directoryPath, relativePath, watches }] of batch.entries()) {
                    const info = metadata[index];
                    if (!info) continue;
                    const file = snapshotFile(info);
                    const changeTimeNs = String(info.ctimeNs);
                    // Each watch has its own baseline. A file qualifies if any current watch still sees an arrival.
                    let latest: PendingWatch | undefined;
                    for (const watch of watches) {
                        if (latest && latest.pending.writeOrder >= watch.pending.writeOrder) continue;
                        const { state, pending, previous } = watch;
                        if (state.settleTimers.get(relativePath) !== pending) continue;
                        if (!isNewFolderFile(previous, file, changeTimeNs, pending.renamed)) continue;
                        latest = watch;
                    }
                    if (!latest) continue;
                    pendingFiles.push({
                        writeOrder: latest.pending.writeOrder,
                        file: { sourceInstanceId: latest.sourceInstanceId, directoryPath, relativePath,
                            sizeBytes: file.sizeBytes, lastWriteAt: file.mtimeMs, settleMs: latest.state.settleMs },
                    });
                }
            }
            pendingFiles.sort((left, right) => right.writeOrder - left.writeOrder);
            return {
                files: pendingFiles.slice(0, limit).map(({ file }) => ({
                    ...file,
                    previewId: computeCanonicalDomainSeparatedDigest('happier.machine.folder.arrival.preview.v1', [
                        file.directoryPath, file.relativePath,
                    ]),
                })),
                remainingCount: Math.max(0, pendingFiles.length - limit),
            };
        },

        observePending(context, definitions, invalidate) {
            const listener = () => invalidate();
            const keys = [...watchKeys(definitions, ref => ref.machineId === context.chosenMachine?.machineId).keys()];
            for (const key of keys) {
                const listeners = pendingListeners.get(key) ?? new Set<() => void>();
                listeners.add(listener);
                pendingListeners.set(key, listeners);
            }
            return { dispose() {
                for (const key of keys) {
                    const listeners = pendingListeners.get(key);
                    if (listeners?.delete(listener) && listeners.size === 0) pendingListeners.delete(key);
                }
            } };
        },

        async retire({ context, definitions }) {
            const own = context.materialization;
            const activeRecipients = new Map<string, Map<string, PluginCheckpointedEventSourceDefinitionV1>>();
            for (const [key, definition] of watchDefinitions(definitions, ref => own !== undefined && arePluginMachineMaterializationRefsEqual(own, ref))) {
                const state = liveWatchers.get(key);
                if (!state) continue;
                let recipients = activeRecipients.get(key);
                if (!recipients) {
                    recipients = new Map();
                    activeRecipients.set(key, recipients);
                }
                const recipient = folderRecipientKey(definition);
                // Reuse the definition from continuous enrollment. A trigger
                // that disappeared and returned starts with the next arrival.
                recipients.set(recipient, state.recipients.get(recipient) ?? definition);
            }
            for (const [key, state] of liveWatchers.entries()) {
                const recipients = activeRecipients.get(key);
                if (recipients) {
                    state.recipients = recipients;
                    const watching = new Set([...recipients.values()].map(folderTriggerKey));
                    for (const trigger of state.gapTriggers) if (!watching.has(trigger)) state.gapTriggers.delete(trigger);
                } else {
                    disposeWatchState(state);
                    liveWatchers.delete(key);
                    turnedOff.add(key);
                    state.folderRefresh.watchKeys.delete(key);
                    if (state.folderRefresh.watchKeys.size === 0) folderRefreshes.delete(state.directoryPath);
                }
            }
            return { complete: true };
        },

        subscribeWake(wake) {
            wakeCallback = wake;
            return {
                dispose() {
                    if (wakeCallback !== wake) return;
                    wakeCallback = null;
                    for (const state of liveWatchers.values()) disposeWatchState(state);
                    liveWatchers.clear();
                    folderRefreshes.clear();
                },
            };
        },

        async observe({ context, definition, definitions, source }) {
            const basis = watchStateKey(definition.sourceInstanceId, source);
            const watching = liveWatchers.get(basis);
            const pending = watching?.pendingCheckpoint;
            if (watching && pending) {
                if (pending.observations.length > 0 && pending.observations[0]?.subjectContexts === undefined) {
                    return routePendingObservations(context, watching, pending);
                }
                return pending;
            }
            // The basis names this Machine, whose id belongs to one Home and Account.
            const key = checkpointKey(basis);
            // A large folder's list doesn't fit into one Account value, so it stays on the Machine that watches.
            const storage = context.services.storage.daemon;
            const retained = await storage.get(key, { signal: context.signal });
            const retainedFiles = isStoredCheckpoint(retained) && retained.basis === basis ? retained.files : undefined;

            const { state, newlyAttached, watcherDegraded } = await ensureNativeWatcher(basis, definition.sourceInstanceId, source, definitions);
            const observedAt = now();
            if (retainedFiles) state.baselineFiles = retainedFiles;

            if (state.watcher === null) {
                return {
                    observations: [],
                    complete: true,
                    nextEligibleAt: observedAt + 30_000,
                    status: { state: 'attention', code: 'watcher_error' },
                };
            }

            const stored = state.baselineFiles;
            // First setup captures existing files. An attached watcher can recover from its last saved baseline.
            if (!stored) {
                let baselineFiles: Record<string, FileSnapshot>;
                try {
                    ({ files: baselineFiles } = await scanDirectorySnapshot(source.directoryPath));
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
                const result: PluginCheckpointedEventAttemptResultV1<FolderCheckpointCandidate> = {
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
                state.attachEndsGap = true;
                state.pendingCheckpoint = result;
                return result;
            }

            // Reconcile unknown entries on a gap while preserving pending named arrivals on the live watcher.
            const reconcile = newlyAttached || state.observationGap || retainedFiles === undefined;
            state.observationGap = false;
            let nextFiles: Map<string, FileSnapshot> | null = null;
            let scanArrivals: Set<string> | undefined;
            try {
                if (reconcile) {
                    const { files, arrivals } = await scanDirectorySnapshot(source.directoryPath, stored);
                    nextFiles = new Map(Object.entries(files));
                    scanArrivals = arrivals;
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
            if (nextFiles) {
                for (const name of nextFiles.keys()) {
                    if (!state.settleTimers.has(name) && !state.settledQueue.has(name)) continue;
                    // A named observation still needs its previous identity to tell an edit from a replacement.
                    if (Object.hasOwn(stored, name)) nextFiles.set(name, stored[name]!);
                    else nextFiles.delete(name);
                    scanArrivals?.delete(name);
                }
            }
            const gap = (newlyAttached && state.attachEndsGap) || (scanArrivals !== undefined && scanArrivals.size > 0);
            state.attachEndsGap = true;
            const gapTriggers = new Set([...state.recipients.values()].map(folderTriggerKey));
            if (gap) state.gapTriggers = gapTriggers;
            const status = gap
                ? { state: 'attention' as const, code: 'observation_gap', lastObservedAt: observedAt }
                : watcherDegraded ? { state: 'attention' as const, code: 'watcher_error' } : undefined;
            const observations: PluginCheckpointedEventAttemptResultV1<FolderCheckpointCandidate>['observations'][number][] = [];
            const committedSettled = Array.from(state.settledQueue.entries());
            for (const [relativePath, settled] of committedSettled) {
                const previous = Object.hasOwn(stored, relativePath) ? stored[relativePath] : undefined;
                if (settled.file === null) {
                    if (previous || nextFiles?.has(relativePath)) {
                        (nextFiles ??= new Map(Object.entries(stored))).delete(relativePath);
                    }
                    continue;
                }
                const { file } = settled;
                if (reconcile || previous === undefined || previous.sizeBytes !== file.sizeBytes || previous.mtimeMs !== file.mtimeMs
                    || previous.fileIdentity !== file.fileIdentity || previous.birthTimeNs !== file.birthTimeNs) {
                    (nextFiles ??= new Map(Object.entries(stored))).set(relativePath, file);
                }
                if (!isNewFolderFile(previous, file, settled.changeTimeNs, settled.renamed)) {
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
                observations.push({
                    eventRef: { pluginId: MACHINE_SERVICES_PLUGIN_ID, localId: FOLDER_FILE_ARRIVED_EVENT },
                    sourceInstanceId: definition.sourceInstanceId,
                    sourceContractVersion: 1,
                    occurrenceId,
                    occurredAt: settled.arrivedAt,
                    observationReceivedAt: settled.arrivedAt,
                    observedDelta: 1,
                    selectDefinition(member) {
                        const recipient = folderRecipientKey(member);
                        const original = settled.recipients.get(recipient);
                        return original !== undefined && state.recipients.get(recipient) === original;
                    },
                    payload: {
                        relativePath,
                        sizeBytes: file.sizeBytes,
                        arrivedAt: settled.arrivedAt,
                        sourceInstanceId: definition.sourceInstanceId,
                        settleMs: state.settleMs,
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
                        files: nextFiles === null ? stored : Object.fromEntries(nextFiles),
                        lastObservedAt: observedAt,
                    },
                    committedSettled,
                },
                complete: true,
                nextEligibleAt: null,
                ...(status ? { status } : {}),
                ...(gap ? { selectStatusDefinition: (member: PluginCheckpointedEventSourceDefinitionV1) => gapTriggers.has(folderTriggerKey(member)) } : {}),
            };
            // Keep the classified identities and gap date while Machine routing is unavailable.
            if (observations.length > 0 || gap) state.pendingCheckpoint = result;
            return observations.length > 0 ? routePendingObservations(context, state, result) : result;
        },

        async save({ context, definition, source, checkpoint }) {
            await context.services.storage.daemon.set(checkpoint.key, checkpoint.value, { signal: context.signal });
            const state = liveWatchers.get(checkpoint.stateKey ?? watchStateKey(definition.sourceInstanceId, source));
            if (!state) return;
            state.baselineFiles = checkpoint.value.files;
            const wasPending = state.pendingCheckpoint?.checkpoint === checkpoint;
            const savedGap = wasPending && state.pendingCheckpoint?.status?.code === 'observation_gap';
            if (wasPending) state.pendingCheckpoint = null;
            for (const [relativePath, committed] of checkpoint.committedSettled ?? []) {
                if (state.settledQueue.get(relativePath) === committed) {
                    state.settledQueue.delete(relativePath);
                }
            }
            // A native wake may already have been consumed replaying the previous observation.
            // After a gap, look again so the trigger's status returns to observing.
            if (wasPending && (savedGap || state.settledQueue.size > 0 || state.observationGap || state.watcher === null)) {
                void wakeCallback?.(definition.sourceInstanceId).catch(() => {});
            }
        },

        retryAt({ now: currentNow }) {
            return currentNow + 30_000;
        },
    };
}

const folderArrivalAdapter = createFolderArrivalEventSourceAdapter();

export async function runFolderArrivalObserver(context: BackgroundServiceContext): Promise<void> {
    await runCheckpointedPluginEventObserverV1({
        context,
        source: folderArrivalAdapter,
    });
}

/** A setup result takes at most 256 characters as label; the end of a long path names the folder. */
function labelForDirectory(directoryPath: string): string {
    const characters = Array.from(directoryPath.normalize('NFC'));
    return characters.length > 256 ? `…${characters.slice(-255).join('')}` : characters.join('');
}

export function createFolderPendingReadAction(adapter: Pick<FolderArrivalAdapter, 'readPending' | 'observePending'>) {
    async function readDefinitions(context: PluginInvocationContext): Promise<FolderWatchDefinitions> {
        if (!context.requesterAccount) {
            throw new PluginError({ code: 'automation_event_requester_unavailable', message: 'Folder Watch requires an authenticated Account.' });
        }
        const catalog = await readCheckpointedPluginEventSourcesV1(context, { preservePluginErrors: true });
        if (catalog === null) {
            throw new PluginError({ code: 'automation_event_adopted_definitions_unavailable', message: 'Folder Watch sources are unavailable.' });
        }
        return catalog.definitions;
    }

    const observeRead: PluginActionReadObserver = async (_input, invalidate, context) => {
        const catalogChanges = context.services.events.host.subscribe({
            eventId: '@happier/automation/event-sources-invalidated', scope: { kind: 'account' },
        }, event => {
            if (event.payload.definitionsChanged !== false && (!event.payload.pluginIds || event.payload.pluginIds.includes(context.plugin.id))) {
                invalidate.retire();
            }
        });
        try {
            const definitions = await readDefinitions(context);
            const observation = adapter.observePending(context, definitions, invalidate);
            return { async dispose() {
                observation.dispose();
                await catalogChanges.dispose();
            } };
        } catch (error) {
            try { await catalogChanges.dispose(); }
            catch { context.services.logger.warn('Folder Watch read subscription cleanup did not complete'); }
            throw error;
        }
    };

    return {
        title: 'Read files settling in watched folders',
        execution: { target: 'daemon' as const },
        scopes: ['global'] as const,
        surfaces: ['plugin'] as const,
        dangerLevel: 'safe' as const,
        readOnly: true,
        inputSchema: defineProtocolObject({}, { policy: 'closed' }),
        resultSchema: FolderPendingReadResultV1ProtocolSchema,
        async run(_input: unknown, context: PluginInvocationContext): Promise<FolderPendingReadResultV1> {
            return adapter.readPending(context, await readDefinitions(context));
        },
        observeRead,
    };
}

function pendingResourceContextUnavailable(): never {
    throw new PluginError({ code: 'plugin_resource_context_unavailable', message: 'Folder Watch requires an admitted Machine resource context.' });
}

const pendingResourceRuntime: PluginDynamicResourceRuntime = {
    // Both operations use the originating Account's context captured by this producer.
    read: pendingResourceContextUnavailable,
    observe: pendingResourceContextUnavailable,
    createProducer({ readAction, observeAction }) {
        return {
            async read({ signal }) {
                const result = await readAction(FOLDER_PENDING_READ_ACTION_REF_V1, {}, { signal });
                if (!result.ok) throw new PluginError({
                    code: result.errorCode,
                    message: result.error,
                    details: parsePlainJsonValue(result.details),
                });
                return JSON.stringify(result.result);
            },
            observe(invalidate, { signal }) {
                return observeAction(FOLDER_PENDING_READ_ACTION_REF_V1, {}, invalidate, { signal });
            },
            dispose() {},
        };
    },
};

export const folderArrivalEventResources = {
    [FOLDER_PENDING_RESOURCE_REF_V1.localId]: {
        source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'surface',
        execution: { target: 'daemon' }, runtime: pendingResourceRuntime,
    },
} as const;

export const folderArrivalEventActions = {
    [FOLDER_PENDING_READ_ACTION_REF_V1.localId]: createFolderPendingReadAction(folderArrivalAdapter),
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
