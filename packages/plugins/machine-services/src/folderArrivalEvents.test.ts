import { AutomationEventAdmitInputV1Schema } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, renameSync, unlinkSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { EventEmitter } from 'node:events';
import { appendFile, lstat, mkdtemp, readdir, rename, rm, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
    runCheckpointedPluginEventObserverV1,
    type BackgroundServiceContext,
    type PluginCheckpointedEventSourceDefinitionV1,
} from '@happier-dev/plugin-sdk/background-services';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    FOLDER_FILE_ARRIVED_EVENT,
    FOLDER_WATCH_SETUP_ACTION_ID,
    createFolderArrivalEventSourceAdapter,
    createFolderPendingReadAction,
    folderArrivalEventActions,
    validateFolderWatchPathV1,
} from './folderArrivalEvents.js';

vi.mock('node:fs/promises', async importOriginal => {
    const fs = await importOriginal<typeof import('node:fs/promises')>();
    return { ...fs, readdir: vi.fn(fs.readdir), lstat: vi.fn(fs.lstat) };
});

const pluginId = 'happier.machine.services';
const tempDirs: string[] = [];

async function makeTempWatchDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'happier-folder-arrival-'));
    tempDirs.push(dir);
    return dir;
}

afterEach(async () => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!;
        await rm(dir, { recursive: true, force: true });
    }
});

function createMemoryStorageContext() {
    const store = new Map<string, { version: number; value: unknown }>();
    const routing = { serverIdentityId: 'srv_folder_home', machineId: 'machine-1', pluginId };
    const readExecutionRouting = vi.fn<() => Promise<typeof routing | null>>().mockResolvedValue(routing);
    const context = {
        signal: new AbortController().signal,
        materialization: { pluginId, machineId: 'machine-1', materializationId: 'installed' },
        services: {
            actions: { getCurrentExecutionRouting: readExecutionRouting },
            storage: {
                daemon: {
                    async get(key: string) { return store.get(key)?.value ?? null; },
                    async set(key: string, value: unknown) { store.set(key, { version: 1, value }); },
                    async delete(key: string) { store.delete(key); },
                },
            },
        },
    } as unknown as BackgroundServiceContext;
    return { context, store, readExecutionRouting };
}

function makeDefinition(directoryPath: string, settleMs = 60): PluginCheckpointedEventSourceDefinitionV1 {
    return {
        automationId: '11111111-1111-4111-8111-111111111111',
        triggerId: 'folder-trig-1',
        triggerRevision: 1,
        sourceSelectorId: '22222222-2222-4222-8222-222222222222',
        eventRef: { pluginId, localId: FOLDER_FILE_ARRIVED_EVENT },
        sourceInstanceId: `folder:${directoryPath}`,
        sourceContractVersion: 1,
        sourceConfig: {
            v: 1,
            machineId: 'machine-1',
            directoryPath,
            settleMs,
        },
        observationTransport: {
            kind: 'checkpointedPull',
            watcherMaterializationRef: { pluginId, machineId: 'machine-1', materializationId: 'installed' },
        },
        filter: null,
        maximumObservationAgeMs: null,
    };
}

describe('settled machine-local folder file-arrival observer', () => {
    it.each(['initial scan', 'reconnect'])('retries a folder %s when a listed file cannot be inspected', async phase => {
        const dir = await makeTempWatchDir();
        const { context } = createMemoryStorageContext();
        const definition = makeDefinition(dir);
        const first = createFolderArrivalEventSourceAdapter();
        const args = { context, definition, definitions: [definition], source: first.decode(definition)!, isCurrent: async () => true };
        if (phase === 'reconnect') {
            const subscription = first.subscribeWake!(async () => {});
            try {
                const baseline = await first.observe(args);
                await first.save({ ...args, checkpoint: baseline.checkpoint! });
            } finally {
                subscription.dispose();
            }
        }

        const file = join(dir, 'already-present.pdf');
        await writeFile(file, 'original');
        const adapter = createFolderArrivalEventSourceAdapter();
        let wake!: () => void;
        const woke = new Promise<void>(resolve => { wake = resolve; });
        const subscription = adapter.subscribeWake!(async () => { wake(); });
        try {
            vi.mocked(lstat).mockRejectedValueOnce(Object.assign(new Error('metadata read failed'), { code: 'EIO' }));
            const failed = await adapter.observe(args);
            expect(failed.status?.code).toBe('watcher_error');
            expect(failed.checkpoint).toBeUndefined();
            expect(failed.observations).toEqual([]);

            const recovered = await adapter.observe(args);
            expect(recovered.checkpoint?.value.files).toHaveProperty(['already-present.pdf']);
            expect(recovered.observations).toEqual([]);
            if (phase === 'reconnect') expect(recovered.status?.code).toBe('observation_gap');
            await adapter.save({ ...args, checkpoint: recovered.checkpoint! });

            await writeFile(file, 'edited in place');
            await woke;
            expect((await adapter.observe(args)).observations).toEqual([]);
        } finally {
            subscription.dispose();
        }
    });

    it('saves an oversized initial baseline without reporting pre-existing files', async () => {
        const dir = await makeTempWatchDir();
        const { context, store } = createMemoryStorageContext();
        for (let start = 0; start < 600; start += 30) {
            await Promise.all(Array.from({ length: 30 }, (_, offset) =>
                writeFile(join(dir, `existing-${start + offset}-${'a'.repeat(96)}.pdf`), 'existing')));
        }
        const definition = makeDefinition(dir);
        const adapter = createFolderArrivalEventSourceAdapter();
        const wake = Promise.withResolvers<void>();
        const sub = adapter.subscribeWake!(async () => wake.resolve());
        try {
            const attempt = { context, definition, definitions: [definition], source: adapter.decode(definition)!,
                isCurrent: async () => true };
            const baseline = await adapter.observe(attempt);
            expect(baseline.observations).toHaveLength(0);
            await expect(adapter.save({ ...attempt, checkpoint: baseline.checkpoint! })).resolves.toBeUndefined();
            expect((Array.from(store.values())[0]?.value as { files: object }).files).toBeDefined();
            await writeFile(join(dir, 'arrived.pdf'), 'arrived live');
            await wake.promise;
            const arrival = await adapter.observe(attempt);
            expect(arrival.observations.map(value => value.payload)).toEqual([
                expect.objectContaining({ relativePath: 'arrived.pdf' }),
            ]);
            await adapter.save({ ...attempt, checkpoint: arrival.checkpoint! });
            expect((await adapter.observe(attempt)).observations).toHaveLength(0);
        } finally {
            sub.dispose();
        }
    });

    it.each(['missing', 'wrong version', 'failed initial save'])('keeps named arrivals after a %s checkpoint', async failure => {
        const dir = await makeTempWatchDir();
        const { context, store } = createMemoryStorageContext();
        const definition = makeDefinition(dir);
        const adapter = createFolderArrivalEventSourceAdapter();
        const args = { context, definition, definitions: [definition], source: adapter.decode(definition)!, isCurrent: async () => true };
        const wake = vi.fn(async () => {});
        const sub = adapter.subscribeWake!(wake);
        try {
            const preExisting = join(dir, 'existing.txt');
            await writeFile(preExisting, 'already present');
            const baseline = await adapter.observe(args);
            expect(baseline.observations).toEqual([]);
            if (failure === 'failed initial save') {
                const write = vi.spyOn(context.services.storage.daemon, 'set').mockRejectedValueOnce(new Error('disk write failed'));
                await expect(adapter.save({ ...args, checkpoint: baseline.checkpoint! })).rejects.toThrow('disk write failed');
                write.mockRestore();
            } else {
                await adapter.save({ ...args, checkpoint: baseline.checkpoint! });
                if (failure === 'missing') store.clear();
                else store.set(baseline.checkpoint!.key, { version: 1, value: { ...baseline.checkpoint!.value, v: 0 } });
            }

            const arrived = join(dir, 'arrived.txt');
            await writeFile(arrived, 'new');
            await vi.waitFor(() => expect(wake).toHaveBeenCalled());
            let recovered = await adapter.observe(args);
            if (recovered.observations.length === 0 && failure === 'failed initial save' && recovered.checkpoint) {
                await adapter.save({ ...args, checkpoint: recovered.checkpoint });
                recovered = await adapter.observe(args);
            }
            expect(recovered.observations).toMatchObject([{ payload: { relativePath: 'arrived.txt' } }]);
            await adapter.save({ ...args, checkpoint: recovered.checkpoint! });
            wake.mockClear();
            await writeFile(arrived, 'edited in place');
            await vi.waitFor(() => expect(wake).toHaveBeenCalled());
            expect((await adapter.observe(args)).observations).toEqual([]);
        } finally {
            sub.dispose();
        }
    });

    it('starts watching a folder with only the Machine checkpoint store', async () => {
        const dir = await makeTempWatchDir();
        const { context, store } = createMemoryStorageContext();
        const definition = makeDefinition(dir);
        await writeFile(join(dir, 'existing.pdf'), 'existing');
        const adapter = createFolderArrivalEventSourceAdapter();
        const subscription = adapter.subscribeWake!(async () => {});
        const attempt = { context, definition, definitions: [definition], source: adapter.decode(definition)!,
            isCurrent: async () => true };
        try {
            const baseline = await adapter.observe(attempt);
            expect(baseline.observations).toHaveLength(0);
            await adapter.save({ ...attempt, checkpoint: baseline.checkpoint! });
            expect(Array.from(store.values())[0]?.value).toMatchObject({ files: { 'existing.pdf': { sizeBytes: 8 } } });
        } finally {
            subscription.dispose();
        }
    });

    it.each(['omitted first', 'explicit first', 'different intervals'] as const)(
        'starts each Workflow for every file when watchers share a folder (%s)', async order => {
            const dir = await makeTempWatchDir();
            const { context: storageContext } = createMemoryStorageContext();
            const first = makeDefinition(dir);
            const second = {
                ...makeDefinition(dir, 5_000),
                automationId: '33333333-3333-4333-8333-333333333333',
                triggerId: 'folder-trig-2',
                sourceSelectorId: '44444444-4444-4444-8444-444444444444',
            };
            const omitted = { ...first, sourceConfig: { v: 1, machineId: 'machine-1', directoryPath: dir } };
            const definitions = order === 'omitted first' ? [omitted, second]
                : order === 'explicit first' ? [second, omitted] : [first, second];
            const observing = new Set<string>();
            const admitted = new Map<string, number>();
            const controller = new AbortController();
            const context = {
                ...storageContext, signal: controller.signal, plugin: { id: pluginId },
                services: {
                    ...storageContext.services,
                    events: { host: { subscribe: () => ({ dispose() {} }) } },
                    actions: {
                        ...storageContext.services.actions,
                        async execute(id: string, input: { knownRevision?: string; state?: string; triggerId?: string }) {
                            if (id === 'automation.event.sources.list') {
                                return input.knownRevision === '1' ? { kind: 'unchanged', revision: '1' }
                                    : { kind: 'page', revision: '1', definitions, nextCursor: null };
                            }
                            if (id === 'automation.event.source.status.report') {
                                if (input.state === 'observing' && input.triggerId) observing.add(input.triggerId);
                                return {};
                            }
                            if (id !== 'automation.event.admit') throw new Error(`Unexpected action ${id}`);
                            const request = AutomationEventAdmitInputV1Schema.parse(input);
                            const payload = request.payload as { relativePath: string };
                            return { results: request.definitions.map(({ triggerId }) => {
                                const key = `${triggerId}/${payload.relativePath}`;
                                admitted.set(key, (admitted.get(key) ?? 0) + 1);
                                return { kind: 'admitted', checkpointSafe: true, runId: `run-${admitted.size}` };
                            }) };
                        },
                    },
                },
            } as unknown as BackgroundServiceContext;
            const running = runCheckpointedPluginEventObserverV1({
                context, source: createFolderArrivalEventSourceAdapter(),
            });
            try {
                await vi.waitFor(() => expect([...observing].sort()).toEqual([first.triggerId, second.triggerId]));
                const files = ['first.pdf', 'second.pdf'];
                for (const file of files) await writeFile(join(dir, file), 'new arrival');
                const expected = new Map([first, second].flatMap(({ triggerId }) =>
                    files.map(file => [`${triggerId}/${file}`, 1] as const)));
                await vi.waitFor(() => expect(admitted).toEqual(expected), { timeout: 7_000 });
            } finally {
                controller.abort();
                await running;
            }
        }, 12_000,
    );

    it('refuses root and system paths at setup validation', () => {
        expect(validateFolderWatchPathV1('/').ok).toBe(false);
        expect(validateFolderWatchPathV1('/etc').ok).toBe(false);
        expect(validateFolderWatchPathV1('/proc/self').ok).toBe(false);
        expect(validateFolderWatchPathV1('/tmp/invoices').ok).toBe(true);
    });

    it('accepts Windows drive and UNC paths while refusing Windows root, system, and drive-relative paths', () => {
        expect(validateFolderWatchPathV1('C:\\Users\\alice\\inbox')).toEqual({
            ok: true,
            canonicalPath: 'C:\\Users\\alice\\inbox',
        });
        expect(validateFolderWatchPathV1('C:/Users/alice/inbox/')).toEqual({
            ok: true,
            canonicalPath: 'C:\\Users\\alice\\inbox',
        });
        expect(validateFolderWatchPathV1('\\\\server\\share\\inbox')).toEqual({
            ok: true,
            canonicalPath: '\\\\server\\share\\inbox',
        });
        expect(validateFolderWatchPathV1('C:\\')).toMatchObject({ ok: false, code: 'blocked_system_path' });
        expect(validateFolderWatchPathV1('C:\\Windows\\System32')).toMatchObject({ ok: false, code: 'blocked_system_path' });
        expect(validateFolderWatchPathV1('\\\\server\\share')).toMatchObject({ ok: false, code: 'blocked_system_path' });
        expect(validateFolderWatchPathV1('C:relative\\path')).toMatchObject({ ok: false, code: 'invalid_folder_path' });
    });

    it('captures explicit initial baseline with 0 events on pre-existing files and 0 idle polls', async () => {
        const dir = await makeTempWatchDir();
        await writeFile(join(dir, 'preexisting-1.pdf'), 'hello');
        await writeFile(join(dir, 'preexisting-2.pdf'), 'world');

        const { context } = createMemoryStorageContext();
        const def = makeDefinition(dir, 50);
        const wakeSpy = vi.fn(async () => {});
        const adapter = createFolderArrivalEventSourceAdapter(Date.now, (() =>
            Object.assign(new EventEmitter(), { close() {} })) as unknown as typeof watch);
        const decoded = adapter.decode(def);
        expect(decoded).not.toBeNull();

        const sub = adapter.subscribeWake!(wakeSpy);
        try {
            const first = await adapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded!,
                isCurrent: async () => true,
            });
            expect(first.observations).toHaveLength(0);
            expect(first.nextEligibleAt).toBeNull();
            expect(first.complete).toBe(true);
            await adapter.save({
                context,
                definition: def,
                definitions: [def],
                source: decoded!,
                isCurrent: async () => true,
                checkpoint: first.checkpoint!,
            });

            // Idle period: 0 wakes, 0 polls
            await new Promise((resolve) => setTimeout(resolve, 120));
            expect(wakeSpy).not.toHaveBeenCalled();
        } finally {
            sub.dispose();
        }
    });

    it('emits the executing Home and Machine for each settled arrival in one batch without rescanning', async () => {
        vi.mocked(readdir).mockClear();
        const dir = await makeTempWatchDir();
        const staging = await makeTempWatchDir();
        await writeFile(join(dir, 'already-present.pdf'), 'baseline');
        await writeFile(join(staging, 'receipt.pdf'), 'pdf-bytes-12345');
        await writeFile(join(staging, 'invoice.pdf'), 'invoice-bytes');
        const { context, readExecutionRouting } = createMemoryStorageContext();
        const def: PluginCheckpointedEventSourceDefinitionV1 = {
            ...makeDefinition(dir, 60),
            subject: { kind: 'machine', serverId: 'srv_other_home', machineId: 'machine-other' },
        };
        const adapter = createFolderArrivalEventSourceAdapter();
        const decoded = adapter.decode(def)!;

        let wakeCount = 0;
        let resolveTwoWakes!: () => void;
        const twoWakes = new Promise<void>((resolve) => {
            resolveTwoWakes = resolve;
        });
        const sub = adapter.subscribeWake!(async () => {
            wakeCount += 1;
            if (wakeCount === 2) resolveTwoWakes();
        });
        try {
            const baseline = await adapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            });
            expect(baseline.observations).toHaveLength(0);
            await adapter.save({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
                checkpoint: baseline.checkpoint!,
            });

            expect(readdir).toHaveBeenCalledTimes(1);
            expect(readExecutionRouting).not.toHaveBeenCalled();

            await rename(join(staging, 'receipt.pdf'), join(dir, 'receipt.pdf'));
            await rename(join(staging, 'invoice.pdf'), join(dir, 'invoice.pdf'));
            await Promise.race([
                twoWakes,
                new Promise<never>((_, reject) => setTimeout(() => reject(new Error('expected both settled arrivals to wake')), 2000)),
            ]);

            const arrival = await adapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            });
            expect(arrival.observations).toHaveLength(2);
            expect(arrival.observations.map(observation => observation.payload)).toEqual(expect.arrayContaining([
                expect.objectContaining({ relativePath: 'receipt.pdf', sizeBytes: Buffer.byteLength('pdf-bytes-12345'), settleMs: 60 }),
                expect.objectContaining({ relativePath: 'invoice.pdf', sizeBytes: Buffer.byteLength('invoice-bytes'), settleMs: 60 }),
            ]));
            for (const observation of arrival.observations) {
                expect(observation.eventRef).toEqual({ pluginId, localId: FOLDER_FILE_ARRIVED_EVENT });
                expect(observation.observationReceivedAt).toBe(observation.occurredAt);
                expect(observation.observedDelta).toBe(1);
                expect(observation.subjectContexts).toEqual([
                    { role: 'context', subject: { kind: 'machine', serverId: 'srv_folder_home', machineId: 'machine-1' } },
                ]);
                expect(observation.payload).toMatchObject({ sourceInstanceId: def.sourceInstanceId });
            }
            expect(arrival.nextEligibleAt).toBeNull();
            expect(readdir).toHaveBeenCalledTimes(1);
            expect(readExecutionRouting).toHaveBeenCalledTimes(1);
        } finally {
            sub.dispose();
        }
    });

    it.each(['one watch', 'two watches'])('returns the newest twenty unique pending files and counts the rest (%s)', async watchCount => {
        const folders = await Promise.all([makeTempWatchDir(), makeTempWatchDir()]);
        const { context } = createMemoryStorageContext();
        const reader = { ...context, chosenMachine: { machineId: 'machine-1', installationId: 'host-installation' } };
        const setup = folderArrivalEventActions[FOLDER_WATCH_SETUP_ACTION_ID];
        const watches = folders.map(path => ({ path, settleMs: 10_000 }));
        if (watchCount === 'two watches') watches.push({ path: folders[0]!, settleMs: 12_000 });
        const definitions = await Promise.all(watches.map(async ({ path, settleMs }, index) => {
            const definition = makeDefinition(path, settleMs);
            const source = await setup.run(definition.sourceConfig, reader as unknown as Parameters<typeof setup.run>[1]);
            return {
                ...definition,
                triggerId: `folder-trig-${index + 1}`,
                sourceInstanceId: source.sourceInstanceId,
                sourceContractVersion: source.sourceContractVersion,
                sourceConfig: source.sourceConfig,
            };
        }));
        const canonicalFolders = definitions.slice(0, 2).map(definition => definition.sourceConfig.directoryPath);
        const watchers = new Map<string, EventEmitter[]>();
        const watchAtBoundary = ((path: string, callback: (event: string, filename: string) => void) => {
            const watcher = Object.assign(new EventEmitter(), { close() {} });
            watchers.set(path, [...(watchers.get(path) ?? []), watcher]);
            watcher.on('change', callback);
            return watcher;
        }) as unknown as typeof watch;
        const adapter = createFolderArrivalEventSourceAdapter(Date.now, watchAtBoundary);
        const action = createFolderPendingReadAction(adapter);
        const invoke = {
            ...reader, requesterAccount: { accountId: 'guest-account' },
            services: { ...reader.services, actions: {
                async execute() {
                    return { kind: 'page', revision: '1', definitions, nextCursor: null };
                },
            } },
        } as unknown as Parameters<typeof action.run>[1];
        const observer = adapter.subscribeWake!(async () => {});
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            for (const definition of definitions) {
                const args = { context, definition, definitions, source: adapter.decode(definition)!, isCurrent: async () => true };
                const baseline = await adapter.observe(args);
                await adapter.save({ ...args, checkpoint: baseline.checkpoint! });
            }
            const checkpointReads = vi.spyOn(context.services.storage.daemon, 'get');
            const written: Array<{ directoryPath: string; relativePath: string }> = [];
            for (const fileCount of [4, 1000]) {
                for (let index = written.length; index < fileCount; index += 1) {
                    const directoryPath = canonicalFolders[index % canonicalFolders.length]!;
                    const relativePath = `arrival-${Math.floor(index / canonicalFolders.length)}.pdf`;
                    await writeFile(join(directoryPath, relativePath), 'transfer');
                    for (const watcher of watchers.get(directoryPath)!) watcher.emit('change', 'change', relativePath);
                    written.push({ directoryPath, relativePath });
                }
                vi.mocked(lstat).mockClear();
                const result = await action.run({}, invoke);
                expect.soft(vi.mocked(lstat)).toHaveBeenCalledTimes(fileCount);
                expect.soft(result).toMatchObject({
                    files: written.slice(-20).reverse(),
                    remainingCount: Math.max(0, fileCount - 20),
                });
            }
            expect(checkpointReads).not.toHaveBeenCalled();
        } finally {
            observer.dispose();
            vi.useRealTimers();
        }
    });

    it('counts only pending regular arrivals, including beyond a full preview', async () => {
        const dir = await makeTempWatchDir();
        const { context } = createMemoryStorageContext();
        const reader = { ...context, chosenMachine: { machineId: 'machine-1', installationId: 'host-installation' } };
        const definition = makeDefinition(dir, 10_000);
        const watcher = Object.assign(new EventEmitter(), { close() {} });
        const watchAtBoundary = ((_path: string, callback: (event: string, filename: string) => void) => {
            watcher.on('change', callback);
            return watcher;
        }) as unknown as typeof watch;
        const adapter = createFolderArrivalEventSourceAdapter(Date.now, watchAtBoundary);
        const subscription = adapter.subscribeWake!(async () => {});
        try {
            const args = { context, definition, definitions: [definition], source: adapter.decode(definition)!, isCurrent: async () => true };
            const baseline = await adapter.observe(args);
            await adapter.save({ ...args, checkpoint: baseline.checkpoint! });

            const arrival = join(dir, 'transfer.pdf');
            await writeFile(arrival, 'transfer');
            watcher.emit('change', 'change', 'transfer.pdf');
            for (let index = 0; index < 40; index += 1) {
                const name = `other-${index}`;
                if (index % 2 === 0) mkdirSync(join(dir, name));
                else {
                    await writeFile(join(dir, name), 'removed');
                    await unlink(join(dir, name));
                }
                watcher.emit('change', 'rename', name);
            }

            const preview = await adapter.readPending(reader, [definition]);
            expect.soft(preview.files).toMatchObject([{ relativePath: 'transfer.pdf' }]);
            expect.soft(preview.remainingCount).toBe(0);
            for (let index = 0; index < 20; index += 1) {
                const name = `transfer-${index}.pdf`;
                await writeFile(join(dir, name), 'transfer');
                watcher.emit('change', 'change', name);
            }

            const full = await adapter.readPending(reader, [definition]);
            expect(full.files.map(file => file.relativePath)).toEqual(
                Array.from({ length: 20 }, (_, offset) => `transfer-${19 - offset}.pdf`));
            expect(full.remainingCount).toBe(1);
        } finally {
            subscription.dispose();
        }
    });

    it('refreshes immediately at both ends of settling and coalesces additional writes by folder', async () => {
        const path = await makeTempWatchDir();
        const { context } = createMemoryStorageContext();
        const reader = { ...context, chosenMachine: { machineId: 'machine-1', installationId: 'host-installation' } };
        const definitions = [makeDefinition(path, 5_000), makeDefinition(path, 6_000)];
        const watchers: EventEmitter[] = [];
        const watchAtBoundary = ((_path: string, callback: (event: string, filename: string) => void) => {
            const watcher = Object.assign(new EventEmitter(), { close() {} });
            watchers.push(watcher);
            watcher.on('change', callback);
            return watcher;
        }) as unknown as typeof watch;
        const write = (filename: string) => {
            for (const watcher of watchers) watcher.emit('change', 'change', filename);
        };
        let clock = 0;
        const adapter = createFolderArrivalEventSourceAdapter(() => clock, watchAtBoundary);
        const settlingWake = Promise.withResolvers<void>();
        const finishedWake = Promise.withResolvers<void>();
        const observer = adapter.subscribeWake!(async () => { settlingWake.resolve(); await finishedWake.promise; });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            for (const definition of definitions) {
                const args = { context, definition, definitions, source: adapter.decode(definition)!, isCurrent: async () => true };
                const baseline = await adapter.observe(args);
                await adapter.save({ ...args, checkpoint: baseline.checkpoint! });
            }
            const read = vi.fn(async () => adapter.readPending(reader, definitions));
            const subscription = adapter.observePending(reader, definitions, () => { void read(); });
            try {
                for (const file of ['first.pdf', 'second.pdf']) {
                    await writeFile(join(path, file), 'transfer');
                    write(file);
                }
                expect(read).toHaveBeenCalledTimes(4);
                for (let index = 0; index < 100; index += 1) {
                    clock = index;
                    write(index % 2 === 0 ? 'first.pdf' : 'second.pdf');
                }
                expect.soft(read).toHaveBeenCalledTimes(5);
                clock = 1000;
                write('first.pdf');
                expect.soft(read).toHaveBeenCalledTimes(6);
                await vi.advanceTimersByTimeAsync(6_000);
                await settlingWake.promise;
                await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(10));
                await expect(adapter.readPending(reader, definitions)).resolves.toEqual({ files: [], remainingCount: 0 });
            } finally {
                finishedWake.resolve();
                await Promise.allSettled(read.mock.results.map(result => result.value));
                subscription.dispose();
            }
        } finally {
            observer.dispose();
            vi.useRealTimers();
        }
    });

    it('shows only files still settling for the admitted source, then removes the preview when it emits the arrival', async () => {
        const directoryPath = await makeTempWatchDir();
        const { context } = createMemoryStorageContext();
        const definition = makeDefinition(directoryPath);
        const otherSource = { ...definition, sourceInstanceId: 'other-folder' };
        const reader = { ...context, chosenMachine: { machineId: 'machine-1', installationId: 'host-installation' } };
        const otherContext = { ...reader, chosenMachine: { ...reader.chosenMachine, machineId: 'other-machine' } };
        const watcher = Object.assign(new EventEmitter(), { close() {} });
        const watchAtBoundary = ((_path: string, callback: (event: string, filename: string | null) => void) => {
            watcher.on('change', callback);
            return watcher;
        }) as unknown as typeof watch;
        const adapter = createFolderArrivalEventSourceAdapter(Date.now, watchAtBoundary);
        const args = { context, definition, definitions: [definition], source: adapter.decode(definition)!, isCurrent: async () => true };
        let settle!: () => void;
        const settled = new Promise<void>(resolve => { settle = resolve; });
        const wake = vi.fn(async () => { settle(); });
        const observer = adapter.subscribeWake!(wake);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const baseline = await adapter.observe(args);
            await adapter.save({ ...args, checkpoint: baseline.checkpoint! });
            const invalidated = vi.fn();
            const preview = adapter.observePending(reader, [definition], invalidated);
            try {
                await expect(adapter.readPending(reader, [definition])).resolves.toEqual({ files: [], remainingCount: 0 });
                await writeFile(join(directoryPath, 'scanned-invoice.pdf'), 'partial');
                watcher.emit('change', 'change', 'scanned-invoice.pdf');

                expect(invalidated).toHaveBeenCalledTimes(1);
                expect(wake).not.toHaveBeenCalled();

                const action = createFolderPendingReadAction(adapter);
                const denied = new PluginError({ code: 'forbidden', message: 'Machine access unavailable' });
                // The daemon host binds its catalog service to the authenticated requester.
                const invoke = (accountId: string): Parameters<typeof action.run>[1] => ({
                    ...reader, plugin: { id: pluginId }, requesterAccount: { accountId },
                    services: { ...reader.services, actions: {
                        async execute() {
                            if (accountId !== 'guest-account') throw denied;
                            return { kind: 'page', revision: '1', definitions: [definition], nextCursor: null };
                        },
                    } },
                } as unknown as Parameters<typeof action.run>[1]);
                await expect(action.run({}, invoke('guest-account'))).resolves.toMatchObject({
                    files: [{ relativePath: 'scanned-invoice.pdf', sizeBytes: 7 }],
                });
                await expect(action.run({}, invoke('other-account'))).rejects.toBe(denied);
                await expect(adapter.readPending(reader, [definition])).resolves.toMatchObject({ remainingCount: 0, files: [{
                    sourceInstanceId: definition.sourceInstanceId, directoryPath,
                    relativePath: 'scanned-invoice.pdf', sizeBytes: 7, lastWriteAt: expect.any(Number), settleMs: 60,
                }] });
                await expect(adapter.readPending(reader, [otherSource])).resolves.toEqual({ files: [], remainingCount: 0 });
                await expect(adapter.readPending(otherContext, [definition])).resolves.toEqual({ files: [], remainingCount: 0 });
                expect((await adapter.observe(args)).observations).toEqual([]);

                await vi.advanceTimersByTimeAsync(60);
                await settled;
                await expect(adapter.readPending(reader, [definition])).resolves.toEqual({ files: [], remainingCount: 0 });
                expect(invalidated).toHaveBeenCalledTimes(2);
                const arrival = await adapter.observe(args);
                expect(arrival.observations).toHaveLength(1);
                expect(arrival.observations[0]?.payload).toMatchObject({ relativePath: 'scanned-invoice.pdf', sizeBytes: 7 });
            } finally {
                preview.dispose();
            }
        } finally {
            observer.dispose();
            vi.useRealTimers();
        }
    });

    it('emits one arrival when an atomic save replaces a baselined file, even with the same size and mtime', async () => {
        const dir = await makeTempWatchDir();
        const target = join(dir, 'receipt.txt');
        const replacement = join(dir, 'receipt.txt.tmp');
        const timestamp = new Date('2026-01-01T00:00:00Z');
        await writeFile(target, 'old');
        await utimes(target, timestamp, timestamp);

        const { context } = createMemoryStorageContext();
        const definition = makeDefinition(dir);
        const adapter = createFolderArrivalEventSourceAdapter();
        const source = adapter.decode(definition)!;
        const args = { context, definition, definitions: [definition], source, isCurrent: async () => true };
        const subscription = adapter.subscribeWake!(async () => {});
        try {
            const baseline = await adapter.observe(args);
            expect(baseline.observations).toHaveLength(0);
            await adapter.save({ ...args, checkpoint: baseline.checkpoint! });

            async function atomicSave(contents: string) {
                await writeFile(replacement, contents);
                await utimes(replacement, timestamp, timestamp);
                await rename(replacement, target);

                return await vi.waitFor(async () => {
                    const arrival = await adapter.observe(args);
                    expect(arrival.observations).toHaveLength(1);
                    const [observation] = arrival.observations;
                    expect(observation).toMatchObject({
                        observedDelta: 1,
                        payload: { relativePath: 'receipt.txt', sizeBytes: 3 },
                    });
                    await adapter.save({ ...args, checkpoint: arrival.checkpoint! });
                    return observation!.occurrenceId;
                });
            }

            const first = await atomicSave('new');
            const second = await atomicSave('end');
            const third = await atomicSave('one');
            const fourth = await atomicSave('two');
            expect(new Set([first, second, third, fourth]).size).toBe(4);
            expect((await adapter.observe(args)).observations).toHaveLength(0);
        } finally {
            subscription.dispose();
        }
    });

    it.runIf(process.platform === 'linux')('reports immediate same-name recreation and ignores in-place edits', async () => {
        const dir = await makeTempWatchDir();
        const target = join(dir, 'receipt.txt');
        await writeFile(target, 'old');

        const { context } = createMemoryStorageContext();
        const definition = makeDefinition(dir);
        const adapter = createFolderArrivalEventSourceAdapter();
        const args = { context, definition, definitions: [definition], source: adapter.decode(definition)!, isCurrent: async () => true };
        const wake = vi.fn(async () => {});
        const subscription = adapter.subscribeWake!(wake);
        try {
            const baseline = await adapter.observe(args);
            expect(baseline.observations).toEqual([]);
            await adapter.save({ ...args, checkpoint: baseline.checkpoint! });

            async function observeAfterNativeWake() {
                await vi.waitFor(() => expect(wake).toHaveBeenCalled());
                wake.mockClear();
                const result = await adapter.observe(args);
                if (result.checkpoint) await adapter.save({ ...args, checkpoint: result.checkpoint });
                return result.observations;
            }

            const occurrenceIds = new Set<string>();
            for (const contents of ['new', 'end']) {
                // Both filesystem operations finish before the watcher can handle either notification.
                unlinkSync(target);
                writeFileSync(target, contents);
                const arrivals = await observeAfterNativeWake();
                expect(arrivals).toMatchObject([{ payload: { relativePath: 'receipt.txt' } }]);
                occurrenceIds.add(arrivals[0]!.occurrenceId);
                expect((await adapter.observe(args)).observations).toEqual([]);

                await writeFile(target, 'edited in place');
                expect(await observeAfterNativeWake()).toEqual([]);
            }
            expect(occurrenceIds.size).toBe(2);
        } finally {
            subscription.dispose();
        }
    });

    it.runIf(process.platform === 'linux')('follows a replaced directory after a native wake and reports the missed arrival', async () => {
        const root = await makeTempWatchDir();
        const inbox = join(root, 'inbox');
        const archived = join(root, 'archived');
        mkdirSync(inbox);
        const { context } = createMemoryStorageContext();
        const definition = makeDefinition(inbox, 20);
        const adapter = createFolderArrivalEventSourceAdapter();
        const args = { context, definition, definitions: [definition], source: adapter.decode(definition)!, isCurrent: async () => true };
        const wake = vi.fn(async () => {});
        const subscription = adapter.subscribeWake!(wake);
        try {
            const baseline = await adapter.observe(args);
            expect(baseline.observations).toEqual([]);
            await adapter.save({ ...args, checkpoint: baseline.checkpoint! });

            await writeFile(join(inbox, 'control.txt'), 'control');
            await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1));
            const control = await adapter.observe(args);
            expect(control.observations).toMatchObject([{ payload: { relativePath: 'control.txt' } }]);
            await adapter.save({ ...args, checkpoint: control.checkpoint! });
            wake.mockClear();

            // Finish replacing the directory before yielding to the move notification.
            renameSync(inbox, archived);
            mkdirSync(inbox);
            writeFileSync(join(inbox, 'first.txt'), 'missed');
            await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1));
            const gap = await adapter.observe(args);
            expect(gap.status).toEqual({ state: 'attention', code: 'observation_gap', lastObservedAt: expect.any(Number) });
            expect(gap.observations).toEqual([]);
            expect(gap.nextEligibleAt).toBeNull();
            expect(Object.keys(gap.checkpoint!.value.files)).toEqual(['first.txt']);
            await adapter.save({ ...args, checkpoint: gap.checkpoint! });
            wake.mockClear();

            await writeFile(join(archived, 'marker.txt'), 'old directory');
            await writeFile(join(inbox, 'second.txt'), 'new arrival');
            await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1));
            const arrival = await adapter.observe(args);
            expect(arrival.status).toBeUndefined();
            expect(arrival.observations).toMatchObject([{ payload: { relativePath: 'second.txt' } }]);
            expect(arrival.nextEligibleAt).toBeNull();
            await adapter.save({ ...args, checkpoint: arrival.checkpoint! });
            expect(await adapter.observe(args)).toMatchObject({ observations: [], nextEligibleAt: null });
        } finally {
            subscription.dispose();
        }
    });

    it('keeps a named arrival delivered while reattaching out of the missed-file baseline', async () => {
        const dir = await makeTempWatchDir();
        const { context } = createMemoryStorageContext();
        const definition = makeDefinition(dir);
        const first = createFolderArrivalEventSourceAdapter();
        const args = { context, definition, definitions: [definition], source: first.decode(definition)!, isCurrent: async () => true };
        const baseline = await first.observe(args);
        await first.save({ ...args, checkpoint: baseline.checkpoint! });
        // Retiring the first adapter closes the original watcher before the offline arrival.
        const firstSub = first.subscribeWake!(async () => {});
        firstSub.dispose();
        await writeFile(join(dir, 'offline.txt'), 'missed');

        const watcher = Object.assign(new EventEmitter(), { close() {} });
        const reattached = createFolderArrivalEventSourceAdapter(Date.now, ((_path, callback) => {
            watcher.on('change', callback);
            return watcher;
        }) as typeof watch);
        const wake = vi.fn(async () => {});
        const sub = reattached.subscribeWake!(wake);
        const actualFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
        const read = async () => {
            await writeFile(join(dir, 'live.txt'), 'arrived');
            watcher.emit('change', 'rename', 'live.txt');
            return actualFs.readdir(dir, { withFileTypes: true });
        };
        vi.mocked(readdir).mockImplementationOnce(read as typeof readdir);
        try {
            const gap = await reattached.observe(args);
            expect(gap.status?.code).toBe('observation_gap');
            expect(gap.checkpoint?.value.files).toHaveProperty(['offline.txt']);
            expect(gap.checkpoint?.value.files).not.toHaveProperty(['live.txt']);
            await reattached.save({ ...args, checkpoint: gap.checkpoint! });
            const arrival = await vi.waitFor(async () => {
                const next = await reattached.observe(args);
                expect(next.observations).toMatchObject([{ payload: { relativePath: 'live.txt' } }]);
                return next;
            });
            await reattached.save({ ...args, checkpoint: arrival.checkpoint! });
            expect((await reattached.observe(args)).observations).toEqual([]);
        } finally {
            sub.dispose();
        }
    });

    it('waits for a second write before emitting a queued arrival', async () => {
        const directoryPath = await makeTempWatchDir();
        const path = join(directoryPath, 'invoice.pdf');
        const { context } = createMemoryStorageContext();
        const definition = makeDefinition(directoryPath, 50);
        const watcher = Object.assign(new EventEmitter(), { close() {} });
        const watchAtBoundary = ((_path: string, callback: (event: string, filename: string | null) => void) => {
            watcher.on('change', callback);
            return watcher;
        }) as unknown as typeof watch;
        const adapter = createFolderArrivalEventSourceAdapter(Date.now, watchAtBoundary);
        const args = { context, definition, definitions: [definition], source: adapter.decode(definition)!, isCurrent: async () => true };
        const wake = vi.fn(async () => {});
        const sub = adapter.subscribeWake!(wake);
        try {
            const baseline = await adapter.observe(args);
            await adapter.save({ ...args, checkpoint: baseline.checkpoint! });

            await writeFile(path, 'old');
            watcher.emit('change', 'rename', 'invoice.pdf');
            await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1));
            await writeFile(path, 'rewritten');
            watcher.emit('change', 'change', 'invoice.pdf');
            expect((await adapter.observe(args)).observations).toEqual([]);

            await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(2));
            const arrival = await adapter.observe(args);
            expect(arrival.observations).toMatchObject([{
                sourceInstanceId: definition.sourceInstanceId,
                payload: { relativePath: 'invoice.pdf', sizeBytes: Buffer.byteLength('rewritten') },
            }]);
            await adapter.save({ ...args, checkpoint: arrival.checkpoint! });
            expect((await adapter.observe(args)).observations).toEqual([]);
        } finally {
            sub.dispose();
        }
    });

    it.each(['grows', 'keeps its size'] as const)('announces a file that %s while its notifications are late only once it is complete', async change => {
        const directoryPath = await makeTempWatchDir();
        const path = join(directoryPath, 'invoice.pdf');
        const { context } = createMemoryStorageContext();
        const definition = makeDefinition(directoryPath, 1_000);
        const reported = Promise.withResolvers<void>();
        const late: Array<() => void> = [];
        // The real watcher: its first notification arrives, every later one is held back.
        const watchWithLateNotifications = ((directory: string, callback: (event: string, filename: string | null) => void) =>
            watch(directory, (event, filename) => {
                if (late.length > 0) { late.push(() => callback(event, filename)); return; }
                late.push(() => {});
                callback(event, filename);
                reported.resolve();
            })) as unknown as typeof watch;
        const adapter = createFolderArrivalEventSourceAdapter(Date.now, watchWithLateNotifications);
        const args = { context, definition, definitions: [definition], source: adapter.decode(definition)!, isCurrent: async () => true };
        const wake = vi.fn(async () => {});
        const sub = adapter.subscribeWake!(wake);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        // Ends the running interval and lets the real file reads behind it finish.
        const endInterval = async () => { await vi.advanceTimersByTimeAsync(1_000); await delay(50); };
        try {
            const baseline = await adapter.observe(args);
            await adapter.save({ ...args, checkpoint: baseline.checkpoint! });

            writeFileSync(path, 'part 1');
            await reported.promise;
            await delay(50);
            for (const text of ['part 2', 'part 3']) {
                if (change === 'grows') await appendFile(path, text);
                else await writeFile(path, text);
                await endInterval();
                expect(wake).not.toHaveBeenCalled();
                expect((await adapter.observe(args)).observations).toEqual([]);
            }
            // A trigger added while the file settles did not see it arrive.
            const added = { ...definition, triggerId: 'folder-trig-2' };
            await adapter.retire!({ context, definitions: [definition, added] });

            await endInterval();
            expect(wake).toHaveBeenCalledTimes(1);
            const arrival = await adapter.observe(args);
            expect(arrival.observations).toMatchObject([{ payload: {
                relativePath: 'invoice.pdf', sizeBytes: change === 'grows' ? 18 : 6,
            } }]);
            expect([definition, added].map(member => arrival.observations[0]!.selectDefinition!(member))).toEqual([true, false]);
            await adapter.save({ ...args, checkpoint: arrival.checkpoint! });
            expect(vi.getTimerCount()).toBe(0);

            for (const deliver of late) deliver();
            await endInterval();
            expect((await adapter.observe(args)).observations).toEqual([]);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            sub.dispose();
            vi.useRealTimers();
        }
    });

    it('stops waiting for a file that is still being written when the watch ends', async () => {
        const directoryPath = await makeTempWatchDir();
        const path = join(directoryPath, 'invoice.pdf');
        const { context } = createMemoryStorageContext();
        const definition = makeDefinition(directoryPath, 1_000);
        const watcher = Object.assign(new EventEmitter(), { close() {} });
        const adapter = createFolderArrivalEventSourceAdapter(Date.now, ((_path: string, callback: (event: string, filename: string) => void) => {
            watcher.on('change', callback);
            return watcher;
        }) as unknown as typeof watch);
        const args = { context, definition, definitions: [definition], source: adapter.decode(definition)!, isCurrent: async () => true };
        const wake = vi.fn(async () => {});
        const sub = adapter.subscribeWake!(wake);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const baseline = await adapter.observe(args);
            await adapter.save({ ...args, checkpoint: baseline.checkpoint! });
            await writeFile(path, 'part 1');
            watcher.emit('change', 'rename', 'invoice.pdf');
            await delay(50);
            await appendFile(path, 'part 2');
            await vi.advanceTimersByTimeAsync(1_000);
            await delay(50);
            expect(vi.getTimerCount()).toBe(1);

            sub.dispose();
            expect(vi.getTimerCount()).toBe(0);
            await delay(50);
            expect(wake).not.toHaveBeenCalled();
        } finally {
            sub.dispose();
            vi.useRealTimers();
        }
    });

    it('surfaces visible observation_gap on daemon reconnect after offline period and re-baselines cleanly', async () => {
        const dir = await makeTempWatchDir();
        const { context } = createMemoryStorageContext();
        const def = makeDefinition(dir, 50);

        // Session 1: establish initial baseline then go offline (dispose)
        const firstAdapter = createFolderArrivalEventSourceAdapter();
        const decoded = firstAdapter.decode(def)!;
        const sub1 = firstAdapter.subscribeWake!(async () => {});
        const initial = await firstAdapter.observe({
            context,
            definition: def,
            definitions: [def],
            source: decoded,
            isCurrent: async () => true,
        });
        await firstAdapter.save({
            context,
            definition: def,
            definitions: [def],
            source: decoded,
            isCurrent: async () => true,
            checkpoint: initial.checkpoint!,
        });
        sub1.dispose();

        // While daemon is offline, a file arrives in the folder
        await writeFile(join(dir, 'arrived-while-offline.pdf'), 'offline-data');

        // Session 2: fresh adapter instance (daemon reconnect)
        const reconnectedAdapter = createFolderArrivalEventSourceAdapter();
        const sub2 = reconnectedAdapter.subscribeWake!(async () => {});
        try {
            const reconnectResult = await reconnectedAdapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            });
            expect(reconnectResult.status).toEqual({ state: 'attention', code: 'observation_gap', lastObservedAt: expect.any(Number) });
            expect(reconnectResult.observations).toHaveLength(0);
            expect(reconnectResult.complete).toBe(true);
            expect(reconnectResult.nextEligibleAt).toBeNull();
        } finally {
            sub2.dispose();
        }
    });

    it.each([
        { entry: 'a regular file', filename: process.platform === 'win32' ? 'report.txt' : 'receipts\\report.txt', eligible: true },
        ...(process.platform === 'win32' ? [] : [{ entry: 'a file symlink', filename: 'report-link.txt', eligible: false }]),
    ])('applies the same file eligibility to $entry live and after an interruption', async ({ filename, eligible }) => {
        const dir = await makeTempWatchDir();
        const target = join(await makeTempWatchDir(), 'target.txt');
        await writeFile(target, 'outside the watched folder');
        const placeEntry = (name: string) => eligible
            ? writeFile(join(dir, name), 'arrived')
            : symlink(target, join(dir, name));

        const { context } = createMemoryStorageContext();
        const definition = makeDefinition(dir, 50);
        const live = createFolderArrivalEventSourceAdapter();
        const args = { context, definition, definitions: [definition], source: live.decode(definition)!, isCurrent: async () => true };
        const wake = vi.fn(async () => {});
        const subscription = live.subscribeWake!(wake);
        try {
            const baseline = await live.observe(args);
            await live.save({ ...args, checkpoint: baseline.checkpoint! });

            await placeEntry(filename);
            await vi.waitFor(() => expect(wake).toHaveBeenCalled());
            const settled = await live.observe(args);
            expect.soft(settled.observations.map(observation => observation.payload)).toEqual(
                eligible ? [expect.objectContaining({ relativePath: filename })] : [],
            );
            if (settled.checkpoint) await live.save({ ...args, checkpoint: settled.checkpoint });
        } finally {
            subscription.dispose();
        }

        const offlineName = `offline-${filename}`;
        await placeEntry(offlineName);
        const restarted = createFolderArrivalEventSourceAdapter();
        const restartedSubscription = restarted.subscribeWake!(async () => {});
        try {
            const recovered = await restarted.observe(args);
            expect(recovered.observations).toEqual([]);
            expect(recovered.status?.code).toBe('observation_gap');
            expect(Object.keys(recovered.checkpoint!.value.files).sort()).toEqual(
                eligible ? [filename, offlineName].sort() : [],
            );
        } finally {
            restartedSubscription.dispose();
        }
    });

    /** A saved empty baseline, a time without a watch, and the real runner against a Home that records reports. */
    async function setupMissedFile(
        reportGap: (file: string) => void | Promise<void> = () => {},
        watchDirectory: typeof watch = watch,
        whileStopped: 'file arrived' | 'file came and went' | 'nothing changed' = 'file arrived',
    ) {
        const dir = await makeTempWatchDir();
        const { context: storageContext, store } = createMemoryStorageContext();
        const definition = makeDefinition(dir);
        const first = createFolderArrivalEventSourceAdapter();
        const watcher = first.subscribeWake!(() => Promise.resolve());
        const attempt = { context: storageContext, definition, definitions: [definition],
            source: first.decode(definition)!, isCurrent: async () => true };
        try {
            const baseline = await first.observe(attempt);
            await first.save({ ...attempt, checkpoint: baseline.checkpoint! });
        } finally {
            watcher.dispose();
        }
        const missedPath = join(dir, 'missed.pdf');
        if (whileStopped !== 'nothing changed') await writeFile(missedPath, 'arrived offline');
        if (whileStopped === 'file came and went') await unlink(missedPath);

        const confirmed: string[] = [];
        const sentGaps: { triggerId: string; revision: number; at: number }[] = [];
        const gaps: typeof sentGaps = [];
        const observing: string[] = [];
        const admissions: { file: string; triggers: string[] }[] = [];
        let definitions = [definition];
        let revision = 1;
        let invalidate = () => {};
        const setDefinitions = (next: typeof definitions) => {
            definitions = next;
            revision += 1;
            invalidate();
        };
        const startObserver = () => {
            const controller = new AbortController();
            const context = {
                ...storageContext, signal: controller.signal, plugin: { id: pluginId },
                services: {
                    ...storageContext.services,
                    events: { host: { subscribe(_input: unknown, handler: (event: unknown) => void) {
                        invalidate = () => handler({ payload: {} });
                        return { dispose() {} };
                    } } },
                    actions: {
                        ...storageContext.services.actions,
                        async execute(id: string, input: {
                            kind?: string; knownRevision?: string; code?: string; triggerId: string; triggerRevision: number; lastObservedAt: number;
                        }) {
                            if (id === 'automation.event.sources.list') {
                                return input.knownRevision === String(revision) ? { kind: 'unchanged', revision: String(revision) }
                                    : { kind: 'page', revision: String(revision), definitions, nextCursor: null };
                            }
                            if (id === 'automation.event.admit') {
                                const arrival = AutomationEventAdmitInputV1Schema.parse(input);
                                admissions.push({ file: (arrival.payload as { relativePath: string }).relativePath,
                                    triggers: arrival.definitions.map(({ triggerId }) => triggerId) });
                                return { results: arrival.definitions.map(() => ({ kind: 'admitted', runId: 'run-1', checkpointSafe: true })) };
                            }
                            if (id !== 'automation.event.source.status.report') throw new Error(`Unexpected action ${id}`);
                            if (input.kind !== 'source') return {};
                            const gap = { triggerId: input.triggerId, revision: input.triggerRevision, at: input.lastObservedAt };
                            if (input.code === 'observation_gap') {
                                sentGaps.push(gap);
                                await reportGap(missedPath);
                                gaps.push(gap);
                            }
                            if (input.code !== undefined) confirmed.push(input.code);
                            if (input.code === 'none') observing.push(input.triggerId);
                            return {};
                        },
                    },
                },
            } as unknown as BackgroundServiceContext;
            let clock = 1_000;
            const running = runCheckpointedPluginEventObserverV1({
                context, source: createFolderArrivalEventSourceAdapter(Date.now, watchDirectory),
                now: () => clock,
                // Yield like a real wait, so an immediate retry can't starve the test.
                sleep: async delay => { clock += delay; await new Promise(resolve => setTimeout(resolve, 1)); },
            });
            return { async stop() { controller.abort(); await running; } };
        };
        const savedFiles = () => Object.keys(([...store.values()][0]!.value as { files: Record<string, unknown> }).files);
        return { dir, storageContext, store, definition, setDefinitions, confirmed, sentGaps, gaps, observing, admissions, startObserver, savedFiles };
    }

    it.each(['nothing changed', 'file came and went', 'file arrived'] as const)(
        'tells once about the time without a watch when %s, and again after the next restart',
        async whileStopped => {
            const { confirmed, gaps, observing, admissions, startObserver, savedFiles } = await setupMissedFile(undefined, watch, whileStopped);
            const startedAt = Date.now();
            const first = startObserver();
            try {
                await vi.waitFor(() => expect(observing).toHaveLength(1));
                expect(gaps).toEqual([{ triggerId: 'folder-trig-1', revision: 1, at: expect.any(Number) }]);
                expect(gaps[0]!.at).toBeGreaterThanOrEqual(startedAt);
                expect(gaps[0]!.at).toBeLessThanOrEqual(Date.now());
                expect(savedFiles()).toEqual(whileStopped === 'file arrived' ? ['missed.pdf'] : []);
            } finally {
                await first.stop();
            }
            const second = startObserver();
            try {
                await vi.waitFor(() => expect(observing).toHaveLength(2));
                expect(gaps).toHaveLength(2);
                expect(gaps[1]!.at).toBeGreaterThan(gaps[0]!.at);
            } finally {
                await second.stop();
            }
            expect(admissions).toEqual([]);
            expect(confirmed).toEqual(['observation_gap', 'none', 'observation_gap', 'none']);
        },
    );

    it('sends a refused report again with the same time when nothing in the folder changed', async () => {
        let refused = false;
        const { sentGaps, gaps, observing, startObserver } = await setupMissedFile(() => {
            if (refused) return;
            refused = true;
            throw new Error('Home temporarily refused the gap report');
        }, watch, 'nothing changed');
        const observer = startObserver();
        try {
            await vi.waitFor(() => expect(observing).toHaveLength(1));
        } finally {
            await observer.stop();
        }
        expect(sentGaps).toHaveLength(2);
        expect(sentGaps[1]).toEqual(sentGaps[0]);
        expect(gaps).toHaveLength(1);
    });

    it.each(['without a restart', 'across a restart'] as const)(
        'starts fresh after a deliberate pause %s and reports an unexpected close',
        async restart => {
            const watchers = new Map<string, FSWatcher>();
            const closed: FSWatcher[] = [];
            const watchDirectory = ((...args: Parameters<typeof watch>) => {
                const watcher = watch(...args);
                watchers.set(String(args[0]), watcher);
                watcher.on('close', () => closed.push(watcher));
                return watcher;
            }) as typeof watch;
            const { dir, store, definition, setDefinitions, gaps, observing, admissions, startObserver } =
                await setupMissedFile(undefined, watchDirectory, 'nothing changed');
            const otherDir = await makeTempWatchDir();
            const other = { ...makeDefinition(otherDir), triggerId: 'folder-trig-2' };
            const active = [definition, other];
            store.clear();
            setDefinitions(active);
            let observer = startObserver();
            try {
                await vi.waitFor(() => expect(observing).toEqual([definition.triggerId, other.triggerId]));
                expect(gaps).toEqual([]);
                const original = watchers.get(dir)!;
                setDefinitions([other]);
                await vi.waitFor(() => expect(closed).toEqual([original]));
                await writeFile(join(dir, 'paused.pdf'), 'arrived during the pause');
                await writeFile(join(otherDir, 'sibling.pdf'), 'arrived while watched');
                const siblingAdmission = { file: 'sibling.pdf', triggers: [other.triggerId] };
                await vi.waitFor(() => expect(admissions).toEqual([siblingAdmission]));

                const expectedGaps: typeof gaps = [];
                if (restart === 'across a restart') {
                    await observer.stop();
                    observing.length = 0;
                    observer = startObserver();
                    await vi.waitFor(() => expect(observing).toEqual([other.triggerId]));
                    expectedGaps.push({ triggerId: other.triggerId, revision: 1, at: expect.any(Number) });
                }
                const readyCount = observing.filter(triggerId => triggerId === definition.triggerId).length;
                setDefinitions(active);
                await vi.waitFor(() => {
                    expect(observing.filter(triggerId => triggerId === definition.triggerId)).toHaveLength(readyCount + 1);
                });
                expect(watchers.get(dir)).not.toBe(original);
                expect(gaps).toEqual(expectedGaps);
                expect(admissions).toEqual([siblingAdmission]);

                await writeFile(join(dir, 'next.pdf'), 'arrived after resuming');
                const nextAdmission = { file: 'next.pdf', triggers: [definition.triggerId] };
                await vi.waitFor(() => expect(admissions).toEqual([siblingAdmission, nextAdmission]));

                watchers.get(dir)!.close();
                await vi.waitFor(() => expect(gaps).toEqual([
                    ...expectedGaps,
                    { triggerId: definition.triggerId, revision: 1, at: expect.any(Number) },
                ]));
                expect(admissions).toEqual([siblingAdmission, nextAdmission]);
            } finally {
                await observer.stop();
            }
        },
    );

    it('tells every trigger of the folder once, but not one added after the gap', async () => {
        const { definition, setDefinitions, gaps, observing, startObserver } = await setupMissedFile(undefined, watch, 'nothing changed');
        const second = { ...definition, triggerId: 'folder-trig-2' };
        const addedLater = { ...definition, triggerId: 'folder-trig-3' };
        setDefinitions([definition, second]);
        const observer = startObserver();
        try {
            await vi.waitFor(() => expect(observing).toEqual(['folder-trig-1', 'folder-trig-2']));
            setDefinitions([definition, second, addedLater]);
            await vi.waitFor(() => expect(observing).toContain('folder-trig-3'));
        } finally {
            await observer.stop();
        }
        expect(gaps.map(gap => gap.triggerId)).toEqual(['folder-trig-1', 'folder-trig-2']);
    });

    it.each(['Home refused the report', 'saving the baseline failed'])(
        'keeps a waiting gap from a trigger that was added after it, when %s',
        async cause => {
            let beforeRetry = () => {};
            let failed = false;
            const failOnce = () => {
                if (failed) return;
                failed = true;
                beforeRetry();
                throw new Error(cause);
            };
            const { dir, storageContext, definition, setDefinitions, gaps, observing, admissions, startObserver } = await setupMissedFile(
                () => { if (cause === 'Home refused the report') failOnce(); }, watch, 'nothing changed');
            const added = { ...definition, triggerId: 'folder-trig-2' };
            const addedLater = { ...definition, triggerId: 'folder-trig-3' };
            beforeRetry = () => setDefinitions([definition, added]);
            if (cause === 'saving the baseline failed') {
                vi.spyOn(storageContext.services.storage.daemon, 'set').mockImplementationOnce(async () => failOnce());
            }
            const observer = startObserver();
            try {
                await vi.waitFor(() => expect(observing).toEqual(expect.arrayContaining(['folder-trig-1', 'folder-trig-2'])));
                expect(failed).toBe(true);
                setDefinitions([definition, added, addedLater]);
                await vi.waitFor(() => expect(observing).toContain('folder-trig-3'));
                expect(gaps.length).toBeGreaterThan(0);
                expect([...new Set(gaps.map(gap => gap.triggerId))]).toEqual(['folder-trig-1']);
                // Home keeps one row for each time.
                expect(new Set(gaps.map(gap => gap.at)).size).toBe(1);

                await writeFile(join(dir, 'live.pdf'), 'arrived while watched');
                await vi.waitFor(() => expect(admissions).toEqual([
                    { file: 'live.pdf', triggers: ['folder-trig-1', 'folder-trig-2', 'folder-trig-3'] },
                ]));
            } finally {
                await observer.stop();
            }
        },
    );

    it('still tells a trigger that was edited while its gap report was waiting', async () => {
        let beforeRetry = () => {};
        let refused = false;
        const { definition, setDefinitions, sentGaps, gaps, observing, startObserver } = await setupMissedFile(() => {
            if (refused) return;
            refused = true;
            beforeRetry();
            throw new Error('Home temporarily refused the gap report');
        }, watch, 'nothing changed');
        beforeRetry = () => setDefinitions([{ ...definition, triggerRevision: 2 }]);
        const observer = startObserver();
        try {
            await vi.waitFor(() => expect(observing).toHaveLength(1));
        } finally {
            await observer.stop();
        }
        expect(gaps).toEqual([{ triggerId: 'folder-trig-1', revision: 2, at: sentGaps[0]!.at }]);
    });

    it('drops a trigger from a waiting gap when it was turned off and on meanwhile', async () => {
        const { storageContext: context, definition } = await setupMissedFile(undefined, watch, 'nothing changed');
        const other = { ...definition, triggerId: 'folder-trig-2' };
        const definitions = [definition, other];
        const adapter = createFolderArrivalEventSourceAdapter();
        const subscription = adapter.subscribeWake!(async () => {});
        const args = { context, definition, definitions, source: adapter.decode(definition)!, isCurrent: async () => true };
        const retire = (next: typeof definitions) =>
            adapter.retire!({ context, definitions: next, revision: '1', isCurrent: async () => true });
        try {
            const gap = await adapter.observe(args);
            expect(definitions.map(gap.selectStatusDefinition!)).toEqual([true, true]);
            await retire([other]);
            await retire(definitions);
            const waiting = await adapter.observe(args);
            expect(waiting.status).toEqual(gap.status);
            expect(definitions.map(waiting.selectStatusDefinition!)).toEqual([false, true]);
        } finally {
            subscription.dispose();
        }
    });

    it('reports an unexpected native watcher close to Home as one more gap', async () => {
        let capturedWatcher: FSWatcher | undefined;
        const watchDirectory = ((...args: Parameters<typeof watch>) => {
            capturedWatcher = watch(...args);
            return capturedWatcher;
        }) as typeof watch;
        const { confirmed, startObserver, savedFiles } = await setupMissedFile(undefined, watchDirectory);
        const observer = startObserver();
        try {
            await vi.waitFor(() => expect(confirmed).toEqual(['observation_gap', 'none']));
            expect(savedFiles()).toEqual(['missed.pdf']);
            const closedWatcher = capturedWatcher!;
            closedWatcher.close();
            await vi.waitFor(() => expect(confirmed).toEqual(['observation_gap', 'none', 'observation_gap', 'none']));
            expect(capturedWatcher).not.toBe(closedWatcher);
        } finally {
            await observer.stop();
        }
    });

    it('reports a refused gap again before saving the recovered folder baseline', async () => {
        const savedAtReport: string[][] = [];
        const { confirmed, startObserver, savedFiles } = await setupMissedFile(() => {
            savedAtReport.push(savedFiles());
            if (savedAtReport.length === 1) throw new Error('Home temporarily refused the gap report');
        });
        const observer = startObserver();
        try {
            await vi.waitFor(() => expect(savedFiles()).toEqual(['missed.pdf']));
            expect(savedAtReport).toEqual([[], []]);
            expect(confirmed.filter(code => code === 'observation_gap')).toHaveLength(1);
        } finally {
            await observer.stop();
        }
    });

    it('still reports a missed file after a restart when Home refused the first gap report', async () => {
        let reachable = false;
        let refused = 0;
        const { confirmed, startObserver, savedFiles } = await setupMissedFile(() => {
            if (reachable) return;
            refused += 1;
            throw new Error('Home is not reachable');
        });
        const stopped = startObserver();
        await vi.waitFor(() => expect(refused).toBeGreaterThan(0));
        await stopped.stop();
        expect(confirmed).not.toContain('observation_gap');

        reachable = true;
        const restarted = startObserver();
        try {
            await vi.waitFor(() => expect(confirmed).toContain('observation_gap'));
            await vi.waitFor(() => expect(savedFiles()).toEqual(['missed.pdf']));
        } finally {
            await restarted.stop();
        }
    });

    it('replays a refused restart gap even if the missed file disappears before retry', async () => {
        let attempts = 0;
        const { confirmed, startObserver, savedFiles } = await setupMissedFile(async file => {
            attempts += 1;
            if (attempts === 1) {
                await unlink(file);
                throw new Error('Home temporarily refused the gap report');
            }
        });
        const observer = startObserver();
        try {
            await vi.waitFor(() => expect(confirmed).toContain('observation_gap'));
            expect(attempts).toBe(2);
            await vi.waitFor(() => expect(savedFiles()).toEqual([]));
        } finally {
            await observer.stop();
        }
    });

    it('still reports a missed file when saving the recovered baseline fails once', async () => {
        const { storageContext, confirmed, startObserver, savedFiles } = await setupMissedFile();
        const save = vi.spyOn(storageContext.services.storage.daemon, 'set')
            .mockRejectedValueOnce(new Error('transient KV write failure'));
        const observer = startObserver();
        try {
            await vi.waitFor(() => expect(save.mock.calls.length).toBeGreaterThan(1));
            await vi.waitFor(() => expect(savedFiles()).toEqual(['missed.pdf']));
            expect(confirmed.filter(code => code !== 'none').at(-1)).toBe('observation_gap');
        } finally {
            await observer.stop();
        }
    });

    it.each(['removed', 'replaced'] as const)('does not emit a settled file that was %s while the watcher was disconnected', async change => {
        const dir = await makeTempWatchDir();
        const staging = await makeTempWatchDir();
        const { context } = createMemoryStorageContext();
        const definition = makeDefinition(dir, 30);
        const watchers: EventEmitter[] = [];
        const watchAtBoundary = ((_path: string, callback: (event: string, filename: string | null) => void) => {
            const watcher = Object.assign(new EventEmitter(), { close() {} });
            watcher.on('change', callback);
            watchers.push(watcher);
            return watcher;
        }) as unknown as typeof watch;
        const adapter = createFolderArrivalEventSourceAdapter(Date.now, watchAtBoundary);
        const args = { context, definition, definitions: [definition], source: adapter.decode(definition)!, isCurrent: async () => true };
        const wake = vi.fn(async () => {});
        const sub = adapter.subscribeWake!(wake);
        try {
            const baseline = await adapter.observe(args);
            await adapter.save({ ...args, checkpoint: baseline.checkpoint! });
            await writeFile(join(dir, 'a.pdf'), 'old');
            watchers[0]!.emit('change', 'rename', 'a.pdf');
            await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1));

            watchers[0]!.emit('error', new Error('connection lost'));
            if (change === 'removed') await unlink(join(dir, 'a.pdf'));
            else {
                await writeFile(join(staging, 'a.pdf'), 'replacement');
                await rename(join(staging, 'a.pdf'), join(dir, 'a.pdf'));
            }
            const reconnected = await adapter.observe(args);
            expect(reconnected.observations).toEqual([]);
            expect(reconnected.status?.code).toBe('observation_gap');
            await adapter.save({ ...args, checkpoint: reconnected.checkpoint! });

            wake.mockClear();
            await writeFile(join(dir, 'b.pdf'), 'new');
            watchers[1]!.emit('change', 'rename', 'b.pdf');
            await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1));
            const arrival = await adapter.observe(args);
            expect(arrival.observations.map(({ payload }) => payload)).toEqual([expect.objectContaining({ relativePath: 'b.pdf' })]);
        } finally {
            sub.dispose();
        }
    });

    it('reports a downtime gap without an Event when no new file remains in the retained directory snapshot', async () => {
        const dir = await makeTempWatchDir();
        await writeFile(join(dir, 'existing.pdf'), 'original');
        // Give the current file a creation timestamp distinct from its change timestamp where supported.
        await delay(10);
        const now = new Date();
        await utimes(join(dir, 'existing.pdf'), now, now);
        const { context } = createMemoryStorageContext();
        const def = makeDefinition(dir, 50);

        const firstAdapter = createFolderArrivalEventSourceAdapter();
        const decoded = firstAdapter.decode(def)!;
        const sub1 = firstAdapter.subscribeWake!(async () => {});
        const initial = await firstAdapter.observe({
            context,
            definition: def,
            definitions: [def],
            source: decoded,
            isCurrent: async () => true,
        });
        const checkpoint = initial.checkpoint!;
        const { sizeBytes, mtimeMs, fileIdentity } = checkpoint.value.files['existing.pdf']!;
        await firstAdapter.save({
            context,
            definition: def,
            definitions: [def],
            source: decoded,
            isCurrent: async () => true,
            checkpoint: {
                ...checkpoint,
                value: {
                    ...checkpoint.value,
                    files: { 'existing.pdf': { sizeBytes, mtimeMs, ...(fileIdentity === undefined ? {} : { fileIdentity }) } },
                },
            },
        });
        sub1.dispose();

        // While offline, a file arrives and is moved away before reconnect so filenames match the baseline.
        await writeFile(join(dir, 'ephemeral-offline.pdf'), 'gone-before-reconnect');
        await unlink(join(dir, 'ephemeral-offline.pdf'));

        const reconnectedAdapter = createFolderArrivalEventSourceAdapter();
        const sub2 = reconnectedAdapter.subscribeWake!(async () => {});
        try {
            const reconnectResult = await reconnectedAdapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            });
            expect(reconnectResult.status).toEqual({ state: 'attention', code: 'observation_gap', lastObservedAt: expect.any(Number) });
            expect(reconnectResult.observations).toHaveLength(0);
            expect(reconnectResult.complete).toBe(true);
            expect(reconnectResult.nextEligibleAt).toBeNull();
        } finally {
            sub2.dispose();
        }
    });

    it.runIf(process.platform === 'linux')('dates an offline same-inode replacement without starting a historical Run', async () => {
        const dir = await makeTempWatchDir();
        const filename = 'receipt.txt';
        const file = join(dir, filename);
        await writeFile(file, 'original');
        const { context } = createMemoryStorageContext();
        const definition = makeDefinition(dir);
        const initial = createFolderArrivalEventSourceAdapter();
        const args = { context, definition, definitions: [definition], source: initial.decode(definition)!, isCurrent: async () => true };
        const firstSub = initial.subscribeWake!(async () => {});
        const before = await lstat(file, { bigint: true });
        try {
            const baseline = await initial.observe(args);
            await initial.save({ ...args, checkpoint: baseline.checkpoint! });
        } finally {
            firstSub.dispose();
        }
        await unlink(file);
        await writeFile(file, 'replaced');
        const replaced = await lstat(file, { bigint: true });
        // Exercise the same-inode reuse boundary even on filesystems that allocate a new inode.
        const metadata = Object.assign(replaced, { ino: before.ino, birthtimeNs: replaced.ctimeNs });
        const reattached = createFolderArrivalEventSourceAdapter(() => 4_000);
        const sub = reattached.subscribeWake!(async () => {});
        try {
            vi.mocked(lstat).mockResolvedValueOnce(metadata);
            const gap = await reattached.observe(args);
            expect(gap.status).toEqual({ state: 'attention', code: 'observation_gap', lastObservedAt: 4_000 });
            expect(gap.observations).toEqual([]);
            await reattached.save({ ...args, checkpoint: gap.checkpoint! });
            expect((await reattached.observe(args)).status).toBeUndefined();
        } finally {
            sub.dispose();
        }
    });

    it.each([1, 2])('reports one downtime observation_gap for %i newly found files and one for the next restart after a metadata edit', async missed => {
        const directoryPath = await makeTempWatchDir();
        await writeFile(join(directoryPath, 'pre-watch.txt'), 'already here');
        const { context } = createMemoryStorageContext();
        const definition = makeDefinition(directoryPath);
        const first = createFolderArrivalEventSourceAdapter();
        const args = { context, definition, definitions: [definition], source: first.decode(definition)!, isCurrent: async () => true };
        const firstSubscription = first.subscribeWake!(async () => {});
        try {
            const baseline = await first.observe(args);
            expect(baseline.observations).toEqual([]);
            expect(baseline.status).toBeUndefined();
            await first.save({ ...args, checkpoint: baseline.checkpoint! });
        } finally { firstSubscription.dispose(); }
        for (let i = 0; i < missed; i++) await writeFile(join(directoryPath, `offline-${i}.txt`), 'arrived while stopped');
        const restarted = createFolderArrivalEventSourceAdapter();
        const restartedSubscription = restarted.subscribeWake!(async () => {});
        try {
            vi.mocked(readdir).mockClear();
            const gap = await restarted.observe(args);
            expect(gap.observations).toEqual([]);
            expect(gap.status).toEqual({ state: 'attention', code: 'observation_gap', lastObservedAt: expect.any(Number) });
            await restarted.save({ ...args, checkpoint: gap.checkpoint! });
            expect((await restarted.observe(args)).status).toBeUndefined();
            expect(vi.mocked(readdir)).toHaveBeenCalledTimes(1);
        } finally { restartedSubscription.dispose(); }
        // Same files and an in-place metadata/content edit do not represent newly missed arrivals.
        await writeFile(join(directoryPath, 'pre-watch.txt'), 'edited while stopped, same file');
        const again = createFolderArrivalEventSourceAdapter();
        const againSubscription = again.subscribeWake!(async () => {});
        try {
            const unchanged = await again.observe(args);
            expect(unchanged.observations).toEqual([]);
            expect(unchanged.status).toEqual({ state: 'attention', code: 'observation_gap', lastObservedAt: expect.any(Number) });
            await again.save({ ...args, checkpoint: unchanged.checkpoint! });
        } finally { againSubscription.dispose(); }
    });

    it('wakes and re-baselines on a native event with no filename', async () => {
        const dir = await makeTempWatchDir();
        const { context } = createMemoryStorageContext();
        const definition = makeDefinition(dir);
        const watcher = Object.assign(new EventEmitter(), { close() {} });
        const watchAtBoundary = ((_path: string, callback: (event: string, filename: string | null) => void) => {
            watcher.on('change', callback);
            return watcher;
        }) as unknown as typeof watch;
        const adapter = createFolderArrivalEventSourceAdapter(Date.now, watchAtBoundary);
        const args = { context, definition, definitions: [definition], source: adapter.decode(definition)!, isCurrent: async () => true };
        const wake = vi.fn(async () => {});
        const sub = adapter.subscribeWake!(wake);
        try {
            const baseline = await adapter.observe(args);
            await adapter.save({ ...args, checkpoint: baseline.checkpoint! });
            await writeFile(join(dir, 'unidentified.pdf'), 'arrived');
            expect(wake).not.toHaveBeenCalled();

            watcher.emit('change', 'rename', null);
            expect(wake).toHaveBeenCalledExactlyOnceWith(definition.sourceInstanceId);
            const observed = await adapter.observe(args);
            expect(observed.status).toEqual({ state: 'attention', code: 'observation_gap', lastObservedAt: expect.any(Number) });
            expect(observed.checkpoint?.value.files).toHaveProperty(['unidentified.pdf']);
            expect(observed.observations).toEqual([]);
            expect(observed.nextEligibleAt).toBeNull();
            await adapter.save({ ...args, checkpoint: observed.checkpoint! });
            expect((await adapter.observe(args)).status?.code).not.toBe('observation_gap');
            wake.mockClear();

            await writeFile(join(dir, 'identified.pdf'), 'arrived');
            watcher.emit('change', 'rename', 'identified.pdf');
            watcher.emit('change', 'rename', null);
            const overlappingGap = await adapter.observe(args);
            expect(overlappingGap.status).toBeUndefined(); // The named pending live arrival still settles through its watcher.
            expect(overlappingGap.checkpoint?.value.files).not.toHaveProperty(['identified.pdf']);
            if (overlappingGap.checkpoint) await adapter.save({ ...args, checkpoint: overlappingGap.checkpoint });
            await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(2));
            const arrived = await adapter.observe(args);
            expect(arrived.observations).toMatchObject([{ payload: { relativePath: 'identified.pdf' } }]);
        } finally {
            sub.dispose();
        }
    });

    it('handles FSWatcher error events without crashing and reports each lost watch on the next observation', async () => {
        const dir = await makeTempWatchDir();
        const { context } = createMemoryStorageContext();
        const def = makeDefinition(dir, 50);

        let capturedWatcher: FSWatcher | null = null;
        const watchSpy = ((...args: Parameters<typeof watch>) => {
            const w = watch(...args);
            capturedWatcher = w;
            return w;
        }) as typeof watch;

        const adapter = createFolderArrivalEventSourceAdapter(Date.now, watchSpy);
        const decoded = adapter.decode(def)!;
        const sub = adapter.subscribeWake!(async () => {});
        try {
            const baseline = await adapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            });
            await adapter.save({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
                checkpoint: baseline.checkpoint!,
            });

            expect(capturedWatcher).not.toBeNull();
            const closeSpy = vi.spyOn(capturedWatcher!, 'close');

            // Emitting an FSWatcher error must not throw an uncaught exception.
            expect(() => {
                capturedWatcher!.emit('error', Object.assign(new Error('watch failed'), { code: 'EIO' }));
            }).not.toThrow();
            expect(closeSpy).toHaveBeenCalled();

            const afterError = await adapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            });
            expect(afterError.status).toEqual({ state: 'attention', code: 'observation_gap', lastObservedAt: expect.any(Number) });
            expect(afterError.observations).toHaveLength(0);
            const args = { context, definition: def, definitions: [def], source: decoded, isCurrent: async () => true };
            await adapter.save({ ...args, checkpoint: afterError.checkpoint! });

            capturedWatcher!.emit('error', new Error('watch failed again'));
            await writeFile(join(dir, 'missed.pdf'), 'arrived between watcher handles');
            const recovered = await adapter.observe(args);
            expect(recovered.status).toEqual({ state: 'attention', code: 'observation_gap', lastObservedAt: expect.any(Number) });
            expect(recovered.observations).toEqual([]);
            expect(recovered.checkpoint?.value.files).toHaveProperty(['missed.pdf']);
            await adapter.save({ ...args, checkpoint: recovered.checkpoint! });

            const resumed = await adapter.observe(args);
            expect(resumed.status).toBeUndefined();
            expect(resumed.observations).toEqual([]);
        } finally {
            sub.dispose();
        }
    });

    it('surfaces degraded watcher status without crashing when the watched directory is removed', async () => {
        const dir = await makeTempWatchDir();
        const { context } = createMemoryStorageContext();
        const def = makeDefinition(dir, 50);
        const adapter = createFolderArrivalEventSourceAdapter();
        const decoded = adapter.decode(def)!;
        const sub = adapter.subscribeWake!(async () => {});
        try {
            const baseline = await adapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            });
            await adapter.save({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
                checkpoint: baseline.checkpoint!,
            });

            await rm(dir, { recursive: true, force: true });

            const afterRemoval = await adapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            });
            expect(afterRemoval.status).toEqual({ state: 'attention', code: 'watcher_error' });
            expect(afterRemoval.observations).toHaveLength(0);
        } finally {
            sub.dispose();
        }
    });

    it.each(['unchanged', 'deleted', 'edited'])('keeps a dated gap after routing returns for a %s missed file', async change => {
        const dir = await makeTempWatchDir();
        const { context, readExecutionRouting } = createMemoryStorageContext();
        const definition = makeDefinition(dir);
        const watcher = Object.assign(new EventEmitter(), { close() {} });
        const watchAtBoundary = ((_path: string, callback: (event: string, filename: string | null) => void) => {
            watcher.on('change', callback);
            return watcher;
        }) as unknown as typeof watch;
        let clock = 1_000;
        const adapter = createFolderArrivalEventSourceAdapter(() => clock, watchAtBoundary);
        const args = { context, definition, definitions: [definition], source: adapter.decode(definition)!, isCurrent: async () => true };
        const wake = vi.fn(async () => {});
        const sub = adapter.subscribeWake!(wake);
        try {
            const baseline = await adapter.observe(args);
            await adapter.save({ ...args, checkpoint: baseline.checkpoint! });
            await writeFile(join(dir, 'named.pdf'), 'named arrival');
            watcher.emit('change', 'rename', 'named.pdf');
            await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1));
            const unnamed = join(dir, 'unnamed.pdf');
            await writeFile(unnamed, 'unnamed arrival');
            watcher.emit('change', 'rename', null);

            readExecutionRouting.mockResolvedValueOnce(null);
            await expect(adapter.observe(args)).rejects.toMatchObject({ code: 'target_unavailable' });
            clock = 31_000;
            if (change === 'deleted') await unlink(unnamed);
            if (change === 'edited') {
                await writeFile(unnamed, 'edited during routing failure');
                watcher.emit('change', 'change', 'unnamed.pdf');
                await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(3));
            }
            const recovered = await adapter.observe(args);
            expect(recovered.status).toEqual({ state: 'attention', code: 'observation_gap', lastObservedAt: 1_000 });
            expect(recovered.observations).toMatchObject([{ payload: { relativePath: 'named.pdf' } }]);
            expect(recovered.checkpoint?.value.files).toHaveProperty(['unnamed.pdf']);
            await adapter.save({ ...args, checkpoint: recovered.checkpoint! });

            if (change === 'deleted') return;
            wake.mockClear();
            await writeFile(unnamed, 'edited in place');
            watcher.emit('change', 'change', 'unnamed.pdf');
            await vi.waitFor(() => expect(wake).toHaveBeenCalled());
            expect((await adapter.observe(args)).observations).toEqual([]);
        } finally {
            sub.dispose();
        }
    });

    it('retains a settled arrival across unavailable routing and a failed checkpoint save', async () => {
        const dir = await makeTempWatchDir();
        const { context, store, readExecutionRouting } = createMemoryStorageContext();
        const def = makeDefinition(dir, 50);
        const adapter = createFolderArrivalEventSourceAdapter();
        const decoded = adapter.decode(def)!;

        let resolveWake!: () => void;
        const woke = new Promise<void>((resolve) => {
            resolveWake = resolve;
        });
        const sub = adapter.subscribeWake!(async () => {
            resolveWake();
        });
        try {
            const baseline = await adapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            });
            await adapter.save({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
                checkpoint: baseline.checkpoint!,
            });

            await writeFile(join(dir, 'invoice.pdf'), 'important-invoice');
            await Promise.race([
                woke,
                new Promise<never>((_, reject) => setTimeout(() => reject(new Error('folder watch did not wake')), 2000)),
            ]);

            const observation = {
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            };
            readExecutionRouting.mockResolvedValueOnce(null);
            await expect(adapter.observe(observation)).rejects.toMatchObject({ code: 'target_unavailable' });

            const firstAttempt = await adapter.observe(observation);
            expect(firstAttempt.observations).toHaveLength(1);
            expect(firstAttempt.observations[0]?.observedDelta).toBe(1);
            expect(firstAttempt.observations[0]?.observationReceivedAt).toBe(firstAttempt.observations[0]?.occurredAt);
            expect(firstAttempt.observations[0]?.payload).toMatchObject({ relativePath: 'invoice.pdf' });

            const failedSave = vi.spyOn(context.services.storage.daemon, 'set')
                .mockRejectedValueOnce(new Error('transient KV write failure'));

            await expect(adapter.save({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
                checkpoint: firstAttempt.checkpoint!,
            })).rejects.toThrow('transient KV write failure');
            failedSave.mockRestore();

            // Retry observation after failed save: the settled arrival must NOT have been dropped.
            const retryAttempt = await adapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            });
            expect(retryAttempt.observations).toHaveLength(1);
            expect(retryAttempt.observations[0]?.observedDelta).toBe(1);
            expect(retryAttempt.observations[0]?.observationReceivedAt).toBe(firstAttempt.observations[0]?.observationReceivedAt);
            expect(retryAttempt.observations[0]?.payload).toMatchObject({ relativePath: 'invoice.pdf' });

            // Once save() succeeds, the queue is drained and subsequent observations emit 0.
            await adapter.save({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
                checkpoint: retryAttempt.checkpoint!,
            });
            expect(store.size).toBe(1);

            const afterCommit = await adapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            });
            expect(afterCommit.observations).toHaveLength(0);
        } finally {
            sub.dispose();
        }
    });

    it.each([
        'native watcher catalog adoption',
        'macOS and Windows adapter catalog adoption',
        'daemon restart while capacity is full',
    ] as const)('preserves arrivals through %s', async scenario => {
        const dir = await makeTempWatchDir();
        const staging = await makeTempWatchDir();
        const { context: storageContext, store, readExecutionRouting } = createMemoryStorageContext();
        const reader = { ...storageContext, chosenMachine: { machineId: 'machine-1', installationId: 'host-installation' } };
        const controller = new AbortController();
        const first = makeDefinition(dir, 350);
        const second = { ...first, triggerId: 'folder-trig-2' };
        let definitions = [first];
        let revision = '1';
        let invalidate!: () => void;
        let nativeChange: ((type: 'change' | 'rename', name: string) => void) | undefined;
        let currentAdapter: ReturnType<typeof createFolderArrivalEventSourceAdapter>;
        let attachedWatchers = 0;
        let nativeWakes = 0;
        let adoptedSecondTrigger = false;
        const admissions: { file: string; bytes: number; triggers: string[] }[] = [];
        const reportedCodes: string[] = [];
        let atCapacity = scenario === 'daemon restart while capacity is full';
        const sleeps: (() => void)[] = [];
        let clock = 1_000;
        const context = {
            ...storageContext, signal: controller.signal, plugin: { id: pluginId },
            services: {
                ...storageContext.services,
                events: { host: { subscribe(_input: unknown, handler: typeof invalidate) {
                    invalidate = () => Reflect.apply(handler, undefined, [{ payload: {} }]);
                    return { dispose() {} };
                } } },
                actions: {
                    ...storageContext.services.actions,
                    async execute(id: string, value: unknown) {
                        if (id === 'automation.event.sources.list') {
                            return { kind: 'page', revision, definitions, nextCursor: null };
                        }
                        if (id === 'automation.event.admit') {
                            const input = AutomationEventAdmitInputV1Schema.parse(value);
                            const { relativePath, sizeBytes } = input.payload as { relativePath: string; sizeBytes: number };
                            admissions.push({ file: relativePath, bytes: sizeBytes,
                                triggers: input.definitions.map(definition => definition.triggerId) });
                            if (atCapacity) return { results: input.definitions.map(() => ({
                                kind: 'blocked', reason: 'capacity', checkpointSafe: false,
                            })) };
                            return { results: input.definitions.map(() => ({
                                kind: 'admitted', runId: 'run-1', checkpointSafe: true,
                            })) };
                        }
                        if (id !== 'automation.event.source.status.report') throw new Error(`Unexpected action ${id}`);
                        const report = value as { state?: string; code?: string };
                        if (report.code) reportedCodes.push(report.code);
                        return {};
                    },
                },
            },
        } as unknown as BackgroundServiceContext;
        // FSEvents and ReadDirectoryChangesW both deliver named rename and change notices through libuv.
        const watchAtBoundary = ((directory: string, listener: NonNullable<typeof nativeChange>) => {
            attachedWatchers += 1;
            if (scenario === 'native watcher catalog adoption') return watch(directory, listener);
            nativeChange = listener;
            return Object.assign(new EventEmitter(), { close() {}, unref() {} });
        }) as unknown as typeof watch;
        const startObserver = (signal: AbortSignal) => {
            const adapter = createFolderArrivalEventSourceAdapter(() => clock, watchAtBoundary);
            currentAdapter = adapter;
            return runCheckpointedPluginEventObserverV1({
                context: { ...context, signal }, now: () => clock,
                source: {
                    ...adapter,
                    subscribeWake: wake => adapter.subscribeWake!(async sourceInstanceId => {
                        nativeWakes += 1;
                        await wake(sourceInstanceId);
                    }),
                    async retire(attempt) {
                        const result = await adapter.retire!(attempt);
                        adoptedSecondTrigger = attempt.definitions.some(definition => definition.triggerId === second.triggerId);
                        return result;
                    },
                },
                sleep: (ms, signal) => new Promise(resolve => {
                    signal.addEventListener('abort', () => resolve(), { once: true });
                    sleeps.push(() => { clock += ms; resolve(); });
                }),
            });
        };
        const running = startObserver(controller.signal);
        const savedFiles = () => Object.keys(([...store.values()][0]?.value as { files: Record<string, unknown> } | undefined)?.files ?? {});
        const file = async (name: string) => {
            await writeFile(join(dir, name), name);
            nativeChange?.('rename', name);
        };
        const edit = async (name: string) => {
            await appendFile(join(dir, name), ' edited');
            nativeChange?.('change', name);
        };
        const replace = async (name: string) => {
            await rename(join(staging, name), join(dir, name));
            nativeChange?.('rename', name);
        };
        try {
            await vi.waitFor(() => expect(store.size).toBe(1));
            const routing = await readExecutionRouting();
            if (!atCapacity) readExecutionRouting.mockResolvedValue(null);
            await file('a.pdf');
            await vi.waitFor(() => expect(reportedCodes).toContain(atCapacity ? 'capacityBlocked' : 'target_unavailable'));
            await vi.waitFor(() => expect(sleeps).toHaveLength(1));
            if (atCapacity) {
                expect(savedFiles()).toEqual([]);
                expect(admissions).toEqual([{ file: 'a.pdf', bytes: 5, triggers: [first.triggerId] }]);
                controller.abort();
                await running;
                atCapacity = false;
                const nextController = new AbortController();
                const restarted = startObserver(nextController.signal);
                try {
                    await vi.waitFor(() => expect(reportedCodes).toContain('observation_gap'));
                    await vi.waitFor(() => expect(savedFiles()).toEqual(['a.pdf']));
                    expect(admissions).toEqual([{ file: 'a.pdf', bytes: 5, triggers: [first.triggerId] }]);
                } finally {
                    nextController.abort();
                    await restarted;
                }
                return;
            }

            await writeFile(join(staging, 'b.pdf'), 'replacement');
            await writeFile(join(staging, 'e.pdf'), 'replacement');
            // B settles while A still has no routing and only the first trigger watches.
            await file('b.pdf');
            await vi.waitFor(() => expect(nativeWakes).toBe(2));
            // B is written again while queued. D and E are still on their first write.
            await edit('b.pdf');
            await file('d.pdf');
            await file('e.pdf');
            await vi.waitFor(async () => {
                const pending = await currentAdapter.readPending(reader, [first]);
                expect(pending.files.map(file => file.relativePath).sort()).toEqual(['b.pdf', 'd.pdf', 'e.pdf']);
            });
            definitions = [first, second];
            revision = '2';
            invalidate();
            // The new catalog replaces the old sleeping cycle, while routing is still unavailable.
            await vi.waitFor(() => expect(adoptedSecondTrigger).toBe(true));
            await replace('b.pdf');
            await edit('d.pdf');
            await replace('e.pdf');
            readExecutionRouting.mockResolvedValue(routing);
            const failSave = vi.spyOn(storageContext.services.storage.daemon, 'set')
                .mockRejectedValueOnce(new Error('transient checkpoint write failure'));
            // C is a new arrival under both triggers. The wake also releases the pending batch.
            await file('c.pdf');
            await vi.waitFor(() => expect(failSave).toHaveBeenCalled());
            let releasedSleeps = 0;
            await vi.waitFor(() => {
                if (releasedSleeps < sleeps.length) {
                    releasedSleeps = sleeps.length;
                    sleeps.at(-1)!();
                }
                expect(savedFiles().sort()).toEqual(['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf', 'e.pdf']);
            });
            expect(admissions.toSorted((left, right) => left.file.localeCompare(right.file))).toEqual([
                { file: 'a.pdf', bytes: 5, triggers: [first.triggerId] },
                { file: 'b.pdf', bytes: 11, triggers: [first.triggerId, second.triggerId] },
                { file: 'c.pdf', bytes: 5, triggers: [first.triggerId, second.triggerId] },
                { file: 'd.pdf', bytes: 12, triggers: [first.triggerId] },
                { file: 'e.pdf', bytes: 11, triggers: [first.triggerId, second.triggerId] },
            ]);

            controller.abort();
            await running;
            adoptedSecondTrigger = false;
            const nextController = new AbortController();
            const restarted = startObserver(nextController.signal);
            try {
                await vi.waitFor(() => expect(attachedWatchers).toBe(2));
                await file('after-restart.pdf');
                await vi.waitFor(() => expect(savedFiles()).toContain('after-restart.pdf'));
                expect(admissions).toHaveLength(6);
                expect(admissions.at(-1)).toEqual({ file: 'after-restart.pdf', bytes: 17, triggers: [first.triggerId, second.triggerId] });
            } finally {
                nextController.abort();
                await restarted;
            }
        } finally {
            controller.abort();
            await running;
        }
    });

    it('prunes deleted files from the saved checkpoint files map during steady-state observation', async () => {
        const dir = await makeTempWatchDir();
        await writeFile(join(dir, 'keep.pdf'), 'keep-me');
        await writeFile(join(dir, 'remove.pdf'), 'delete-me');

        const { context, store } = createMemoryStorageContext();
        const def = makeDefinition(dir, 50);
        const adapter = createFolderArrivalEventSourceAdapter();
        const decoded = adapter.decode(def)!;

        let resolveWake!: () => void;
        let woke = new Promise<void>((resolve) => {
            resolveWake = resolve;
        });
        const sub = adapter.subscribeWake!(async () => {
            resolveWake();
        });
        try {
            const baseline = await adapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            });
            await adapter.save({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
                checkpoint: baseline.checkpoint!,
            });

            const initialSaved = Array.from(store.values())[0]?.value as { files: Record<string, unknown> };
            expect(Object.keys(initialSaved.files).sort()).toEqual(['keep.pdf', 'remove.pdf']);

            // Delete one of the tracked files and wait for fs.watch wake.
            await unlink(join(dir, 'remove.pdf'));
            await Promise.race([
                woke,
                new Promise<never>((_, reject) => setTimeout(() => reject(new Error('folder watch did not wake on delete')), 2000)),
            ]);

            const afterDelete = await adapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            });
            expect(afterDelete.observations).toHaveLength(0);
            await adapter.save({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
                checkpoint: afterDelete.checkpoint!,
            });

            const prunedSaved = Array.from(store.values())[0]?.value as { files: Record<string, unknown> };
            expect(Object.keys(prunedSaved.files)).toEqual(['keep.pdf']);
            expect('remove.pdf' in prunedSaved.files).toBe(false);
        } finally {
            sub.dispose();
        }
    });

    it('omits checkpoint and performs 0 KV writes on a no-op steady-state wake', async () => {
        const dir = await makeTempWatchDir();
        await writeFile(join(dir, 'stable.pdf'), 'unchanged');

        const { context } = createMemoryStorageContext();
        const kvSetSpy = vi.spyOn(context.services.storage.daemon, 'set');
        const def = makeDefinition(dir, 50);
        const adapter = createFolderArrivalEventSourceAdapter();
        const decoded = adapter.decode(def)!;
        const sub = adapter.subscribeWake!(async () => {});
        try {
            const baseline = await adapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            });
            expect(baseline.checkpoint).toBeDefined();
            await adapter.save({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
                checkpoint: baseline.checkpoint!,
            });
            expect(kvSetSpy).toHaveBeenCalledTimes(1);

            // No-op steady-state wake: nothing arrived, nothing deleted.
            const noopWake = await adapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            });
            expect(noopWake.observations).toHaveLength(0);
            expect(noopWake.checkpoint).toBeUndefined();
            expect(kvSetSpy).toHaveBeenCalledTimes(1);
        } finally {
            sub.dispose();
        }
    });

    it.each(['existing.pdf', '__proto__'])('updates the baseline after editing %s without emitting an arrival', async name => {
        const dir = await makeTempWatchDir();
        await writeFile(join(dir, name), 'v1');

        const { context, store } = createMemoryStorageContext();
        const def = makeDefinition(dir, 50);
        const adapter = createFolderArrivalEventSourceAdapter();
        const decoded = adapter.decode(def)!;

        let resolveWake!: () => void;
        const woke = new Promise<void>((resolve) => {
            resolveWake = resolve;
        });
        const sub = adapter.subscribeWake!(async () => {
            resolveWake();
        });
        try {
            const baseline = await adapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            });
            expect(baseline.observations).toHaveLength(0);
            expect.soft(Object.keys(baseline.checkpoint!.value.files)).toEqual([name]);
            await adapter.save({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
                checkpoint: baseline.checkpoint!,
            });

            // Edit the already-present baseline file in place (new size & mtime).
            await writeFile(join(dir, name), 'v2-updated-baseline-content');
            await Promise.race([
                woke,
                new Promise<never>((_, reject) => setTimeout(() => reject(new Error('folder watch did not wake on edit')), 2000)),
            ]);

            const afterEdit = await adapter.observe({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
            });
            expect(afterEdit.observations).toHaveLength(0);
            expect(afterEdit.checkpoint).toBeDefined();
            await adapter.save({
                context,
                definition: def,
                definitions: [def],
                source: decoded,
                isCurrent: async () => true,
                checkpoint: afterEdit.checkpoint!,
            });

            const saved = Array.from(store.values())[0]?.value as { files: Record<string, { sizeBytes: number }> };
            expect(saved.files[name]?.sizeBytes).toBe(Buffer.byteLength('v2-updated-baseline-content'));
        } finally {
            sub.dispose();
        }
    });

    it('FOLDER-02: isolates watcher, settled queue, and checkpoint state by (machineId, directoryPath, settleMs) so triggers with different settleMs both receive arrivals', async () => {
        const dir = await makeTempWatchDir();
        const { context } = createMemoryStorageContext();
        const fastDef = makeDefinition(dir, 30);
        const slowDef = {
            ...makeDefinition(dir, 120),
            triggerId: 'folder-trig-2',
            sourceSelectorId: '33333333-3333-4333-8333-333333333333',
        };
        const watchers: EventEmitter[] = [];
        const watchAtBoundary = ((_path: string, callback: (event: string, filename: string) => void) => {
            const watcher = Object.assign(new EventEmitter(), { close() {} });
            watcher.on('change', callback);
            watchers.push(watcher);
            return watcher;
        }) as unknown as typeof watch;
        const adapter = createFolderArrivalEventSourceAdapter(Date.now, watchAtBoundary);
        const fastSource = adapter.decode(fastDef)!;
        const slowSource = adapter.decode(slowDef)!;

        let wakeCount = 0;
        let resolveTwoWakes!: () => void;
        const twoWakes = new Promise<void>((resolve) => {
            resolveTwoWakes = resolve;
        });
        const sub = adapter.subscribeWake!(async () => {
            wakeCount += 1;
            if (wakeCount >= 2) resolveTwoWakes();
        });
        try {
            // Establish baselines for both triggers watching the same directory with different settleMs.
            const fastBaseline = await adapter.observe({
                context,
                definition: fastDef,
                definitions: [fastDef],
                source: fastSource,
                isCurrent: async () => true,
            });
            await adapter.save({
                context,
                definition: fastDef,
                definitions: [fastDef],
                source: fastSource,
                isCurrent: async () => true,
                checkpoint: fastBaseline.checkpoint!,
            });

            const slowBaseline = await adapter.observe({
                context,
                definition: slowDef,
                definitions: [slowDef],
                source: slowSource,
                isCurrent: async () => true,
            });
            await adapter.save({
                context,
                definition: slowDef,
                definitions: [slowDef],
                source: slowSource,
                isCurrent: async () => true,
                checkpoint: slowBaseline.checkpoint!,
            });

            // Drop a new file into the shared directory.
            await writeFile(join(dir, 'shared-arrival.pdf'), 'hello-both-triggers');
            for (const watcher of watchers) watcher.emit('change', 'rename', 'shared-arrival.pdf');
            await Promise.race([
                twoWakes,
                new Promise<never>((_, reject) => setTimeout(() => reject(new Error('expected both settle timers to wake')), 2000)),
            ]);

            // Fast trigger observes and saves first; must NOT consume slow trigger's event or checkpoint!
            const fastArrival = await adapter.observe({
                context,
                definition: fastDef,
                definitions: [fastDef],
                source: fastSource,
                isCurrent: async () => true,
            });
            expect(fastArrival.observations).toHaveLength(1);
            expect(fastArrival.observations[0]?.payload).toMatchObject({ relativePath: 'shared-arrival.pdf' });
            await adapter.save({
                context,
                definition: fastDef,
                definitions: [fastDef],
                source: fastSource,
                isCurrent: async () => true,
                checkpoint: fastArrival.checkpoint!,
            });

            // Slow trigger must still observe the same arrival independently.
            const slowArrival = await adapter.observe({
                context,
                definition: slowDef,
                definitions: [slowDef],
                source: slowSource,
                isCurrent: async () => true,
            });
            expect(slowArrival.observations).toHaveLength(1);
            expect(slowArrival.observations[0]?.payload).toMatchObject({ relativePath: 'shared-arrival.pdf' });
        } finally {
            sub.dispose();
        }
    });

    it('retires removed and reconfigured folder watchers via the SDK retire hook while keeping shared active watchers open', async () => {
        const dirA = await makeTempWatchDir();
        const dirB = await makeTempWatchDir();
        const listeners = new Map<string, (eventType: string, filename: string | null) => void>();
        const closedPaths: string[] = [];
        const fakeWatch = ((path: string, listener: (eventType: string, filename: string | null) => void) => {
            listeners.set(path, listener);
            return {
                on() { return this; },
                unref() { return this; },
                close() { closedPaths.push(path); listeners.delete(path); },
            } as unknown as FSWatcher;
        }) as unknown as typeof watch;

        const { context } = createMemoryStorageContext();
        const defA1 = makeDefinition(dirA, 40);
        const defA2 = { ...makeDefinition(dirA, 40), automationId: '33333333-3333-4333-8333-333333333333', triggerId: 'folder-trig-2' };
        const defB = makeDefinition(dirB, 40);
        const wakeSpy = vi.fn(async () => {});
        const adapter = createFolderArrivalEventSourceAdapter(Date.now, fakeWatch);
        expect(typeof adapter.retire).toBe('function');

        const sub = adapter.subscribeWake!(wakeSpy);
        try {
            await adapter.observe({
                context,
                definition: defA1,
                definitions: [defA1, defA2],
                source: adapter.decode(defA1)!,
                isCurrent: async () => true,
            });
            await adapter.observe({
                context,
                definition: defB,
                definitions: [defA1, defA2, defB],
                source: adapter.decode(defB)!,
                isCurrent: async () => true,
            });
            expect(listeners.has(dirA)).toBe(true);
            expect(listeners.has(dirB)).toBe(true);

            // Schedule a settle timer on dirB right before retiring dirB (reconfigured away / removed).
            await writeFile(join(dirB, 'late.pdf'), 'late');
            listeners.get(dirB)?.('rename', 'late.pdf');

            // Remove defA1 (defA2 still watches dirA!) and remove defB completely.
            const retired = await adapter.retire!({
                context,
                definitions: [defA2],
                revision: 'rev-2',
                isCurrent: async () => true,
            });
            expect(retired).toEqual({ complete: true });
            expect(closedPaths).toEqual([dirB]);
            expect(listeners.has(dirA)).toBe(true);
            expect(listeners.has(dirB)).toBe(false);

            // Wait past settleMs: retired dirB must not wake the observer.
            await new Promise((resolve) => setTimeout(resolve, 90));
            expect(wakeSpy).not.toHaveBeenCalled();

            // Retiring the last remaining definition closes dirA too.
            const retiredAll = await adapter.retire!({
                context,
                definitions: [],
                revision: 'rev-3',
                isCurrent: async () => true,
            });
            expect(retiredAll).toEqual({ complete: true });
            expect(closedPaths).toEqual([dirB, dirA]);
        } finally {
            sub.dispose();
        }
    });
});
