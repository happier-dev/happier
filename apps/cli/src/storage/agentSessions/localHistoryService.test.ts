import { watch } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { ExternalSessionProviderFailureError } from '@/session/external/providerOps';
import { createDeferred } from '@/testkit/async/deferred';
import type { LocalHistorySource } from './inventory';
import { createLocalHistoryService } from './localHistoryService';

vi.mock('node:fs', async (importOriginal) => {
    const fs = await importOriginal<typeof import('node:fs')>();
    return { ...fs, watch: vi.fn(fs.watch) };
});

const dayMs = 86_400_000;

describe('Local History native keep', () => {
    it('reads one native retention policy when previewing a shorter period for one source', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-local-history-'));
        const now = 100 * dayMs;
        const retentionReads: string[] = [];
        const inventories: string[] = [];
        function source(agentId: string, sourceKey: string): LocalHistorySource {
            return {
                key: { agentId, sourceKey }, label: sourceKey, storage: 'files',
                async listMetadata() {
                    inventories.push(sourceKey);
                    return [
                        { remoteSessionId: 'old', updatedAtMs: now - 20 * dayMs },
                        { remoteSessionId: 'recent', updatedAtMs: now - 2 * dayMs },
                    ];
                },
                async describe() { return []; },
                retention: {
                    async read() {
                        retentionReads.push(sourceKey);
                        return { currentDays: 30, never: false, defaultDays: 30,
                            minDays: 1, neverDays: 36500, presets: [7, 30], writable: true };
                    },
                },
            };
        }
        const target = source('native', 'primary');
        const sources = [source('native', 'secondary'), source('other', 'remote'), target];
        const service = createLocalHistoryService({
            machineId: 'machine', activeServerDir: directory, now: () => now,
            discover: async agentIds => sources.filter(item => !agentIds || agentIds.includes(item.key.agentId)),
            publishKeptDueAtMs() {},
        });
        try {
            const result = await service.status({ retentionPreview: { source: target.key, days: 7 } });
            expect(result.retentionPreviewCount).toBe(1);
            expect(result.sources).toContainEqual(expect.objectContaining({
                source: target.key,
                retention: expect.objectContaining({ currentDays: 30 }),
            }));
            expect(inventories).toEqual(['primary']);
            expect(retentionReads).toEqual(['primary']);

            const full = await service.status({ includeTotals: true, retentionPreview: { source: target.key, days: 7 } });
            expect(full.retentionPreviewCount).toBe(1);
            expect(full.sources.map(row => row.source)).toEqual(sources.map(item => item.key));
        } finally {
            service.dispose();
            await rm(directory, { force: true, recursive: true });
        }
    });

    it('counts as leaving soon what that filter lists, with nothing kept', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-local-history-'));
        const now = 100 * dayMs;
        const source: LocalHistorySource = {
            key: { agentId: 'fixture', sourceKey: 'native' }, label: 'Fixture', storage: 'files',
            async listMetadata() {
                return [{ remoteSessionId: 'old', updatedAtMs: now - 29 * dayMs }, { remoteSessionId: 'at-boundary', updatedAtMs: now - 23 * dayMs },
                    { remoteSessionId: 'recent', updatedAtMs: now - 2 * dayMs }];
            },
            async describe(candidates) {
                return candidates.map(({ remoteSessionId }) => ({ remoteSessionId, exists: true, paths: null, mtimeMs: null, sizeBytes: 1, subagentTranscripts: 0 }));
            },
            retention: { async read() {
                return { currentDays: 30, never: false, defaultDays: 30, minDays: 1, neverDays: 36500, presets: [30], writable: true };
            } },
        };
        const unknown: LocalHistorySource = { ...source, key: { ...source.key, sourceKey: 'unknown' }, retention: undefined };
        const never: LocalHistorySource = { ...source, key: { ...source.key, sourceKey: 'never' },
            retention: { async read() {
                return { currentDays: null, never: true, defaultDays: 30, minDays: 1, neverDays: 36500, presets: [30], writable: true };
            } },
        };
        const service = createLocalHistoryService({
            machineId: 'machine', activeServerDir: directory, now: () => now,
            discover: async () => [source, unknown, never], publishKeptDueAtMs() {},
        });
        try {
            const listed = await service.list({ leavingSoon: true });
            expect(listed).toMatchObject({ totalCount: 2, rows: [{ kept: false }, { kept: false }] });
            const status = await service.status({ includeTotals: true });
            expect(status).toMatchObject({ leavingSoonCount: listed.totalCount,
                sources: [{ source: source.key, leavingSoonCount: 2 }, { source: unknown.key }, { source: never.key, leavingSoonCount: 0 }],
            });
            expect(status.sources[1]).not.toHaveProperty('leavingSoonCount');
            expect((await service.status({})).sources.every(row => !Object.hasOwn(row, 'leavingSoonCount'))).toBe(true);
        } finally {
            service.dispose();
            await rm(directory, { force: true, recursive: true });
        }
    });

    it.each(['census', 'retention', 'description'] as const)('returns healthy sessions and a typed source row when another Agent refuses %s', async refusal => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-local-history-'));
        let online = false;
        const refused = createDeferred();
        const path = join(directory, 'session.jsonl');
        const unavailable = new ExternalSessionProviderFailureError({
            code: 'agent_unavailable', operation: refusal, message: 'Provider is offline', retryable: true,
        });
        const source: LocalHistorySource = {
            key: { agentId: 'fixture', sourceKey: 'native' }, label: 'Fixture', storage: 'files',
            async listMetadata(signal) {
                await refused.promise;
                signal?.throwIfAborted();
                return [{ remoteSessionId: 'native-session', updatedAtMs: 100, logFacts: { sizeBytes: 2, primaryPath: path } }];
            },
            async describe() {
                return [{ remoteSessionId: 'native-session', exists: true, paths: [path], mtimeMs: 100, sizeBytes: 2, subagentTranscripts: 0 }];
            },
            retention: {
                async read() {
                    return { currentDays: 30, never: false, defaultDays: 30,
                        minDays: 1, neverDays: 36500, presets: [30], writable: true };
                },
            },
        };
        const provider: LocalHistorySource = {
            key: { agentId: 'external', sourceKey: 'remote' }, label: 'External', storage: 'database',
            async listMetadata() {
                refused.resolve();
                if (!online && refusal === 'census') throw unavailable;
                return online ? [] : [{ remoteSessionId: 'remote-session', updatedAtMs: 200 }];
            },
            async describe() {
                if (!online && refusal === 'description') throw unavailable;
                throw new Error('Description should only run for an available candidate');
            },
            retention: {
                async read() {
                    if (!online && refusal === 'retention') throw unavailable;
                    return { currentDays: 30, never: false, defaultDays: 30,
                        minDays: 1, neverDays: 36500, presets: [30], writable: true };
                },
            },
        };
        const service = createLocalHistoryService({
            machineId: 'machine', activeServerDir: directory,
            discover: async () => [source, provider], publishKeptDueAtMs() {},
        });
        try {
            const request = { includeTotals: true };
            const native = { source: source.key, retention: { currentDays: 30, writable: true } };
            await expect(service.list({})).resolves.toMatchObject({ rows: [{ source: source.key, remoteSessionId: 'native-session' }],
                unavailableSources: [{ source: provider.key, label: 'External', code: 'agent_unavailable', retryable: true }],
            });
            await expect(service.status(request)).resolves.toMatchObject({
                sources: [{ ...native, count: 1, sizeBytes: 2 }, { count: refusal === 'census' ? null : 1, sizeBytes: null,
                    ...(refusal === 'retention' && { retention: null, unavailableCode: 'agent_unavailable' }) }],
            });
            online = true;
            await expect(service.status(request)).resolves.toMatchObject({
                sources: [{ ...native, count: 1, sizeBytes: 2 }, { count: 0, sizeBytes: 0 }],
            });
        } finally {
            service.dispose();
            await rm(directory, { force: true, recursive: true });
        }
    });

    it('starts the requested inventory while the native retention policy read is pending', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-local-history-'));
        const policyEntered = createDeferred();
        const policyRelease = createDeferred();
        let inventoryReads = 0;
        const source: LocalHistorySource = {
            key: { agentId: 'native', sourceKey: 'main' }, label: 'Native', storage: 'files',
            async listMetadata() {
                inventoryReads += 1;
                return [{ remoteSessionId: 'row', updatedAtMs: 100 }];
            },
            async describe() { return []; },
            retention: {
                async read() {
                    policyEntered.resolve();
                    await policyRelease.promise;
                    return { currentDays: 30, never: false, defaultDays: 30,
                        minDays: 1, neverDays: 36500, presets: [30], writable: true };
                },
            },
        };
        const service = createLocalHistoryService({
            machineId: 'machine', activeServerDir: directory,
            discover: async () => [source], publishKeptDueAtMs() {},
        });
        const result = service.status({ includeTotals: true });
        try {
            await policyEntered.promise;
            expect.soft(inventoryReads, 'inventory starts before policy reply').toBe(1);
            policyRelease.resolve();
            await expect(result).resolves.toMatchObject({
                sources: [{ source: source.key, count: 1, retention: { currentDays: 30 } }],
            });
            expect(inventoryReads).toBe(1);
        } finally {
            policyRelease.resolve();
            await result.catch(() => {});
            service.dispose();
            await rm(directory, { force: true, recursive: true });
        }
    });

    it('observes native retention edits again after a filesystem watcher error and a refresh', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-local-history-'));
        const nativeDir = join(directory, 'native');
        const config = join(nativeDir, 'retention');
        const initial = Date.UTC(2025, 0, 1);
        const publish = vi.fn<(notice: number | null) => void>();
        await mkdir(nativeDir);
        await writeFile(config, '365');
        const source: LocalHistorySource = {
            key: { agentId: 'fixture', sourceKey: 'native' }, label: 'Fixture', storage: 'files',
            async listMetadata() { return []; },
            async describe() { return []; },
            retention: {
                async read() {
                    return { currentDays: Number(await readFile(config, 'utf8')), never: false, defaultDays: 365,
                        minDays: 1, neverDays: 36500, presets: [30, 365], writable: true, watchPaths: [config] };
                },
            },
            async keep() { return { activityMs: initial, touchedMtimeMs: initial }; },
        };
        const service = createLocalHistoryService({
            machineId: 'machine', activeServerDir: directory, now: () => initial,
            discover: async () => [source], publishKeptDueAtMs: publish,
        });
        try {
            await service.keep({ items: [{ source: source.key, remoteSessionId: 'session' }] });
            expect(publish).toHaveBeenLastCalledWith(initial + 358 * dayMs);
            const nativeWatch = vi.mocked(watch).mock;
            const watcher = await vi.waitFor(() => {
                const index = nativeWatch.calls.findIndex(([path]) => path === nativeDir);
                const result = nativeWatch.results[index];
                if (result?.type !== 'return') throw new Error('Native watch has not attached');
                return result.value;
            });
            // Inject an asynchronous OS watcher failure after native attachment.
            const closed = new Promise<void>(resolve => { watcher.once('close', resolve); });
            watcher.emit('error', new Error('Native watch failed'));
            await closed;
            await service.refreshKeptNotices();
            await writeFile(config, '30');
            await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith(initial + 23 * dayMs));
        } finally {
            service.dispose();
            await rm(directory, { force: true, recursive: true });
        }
    });

    it.each(['never', 'letGo'] as const)('preserves only the omitted source reminder when the earlier keep changes to %s', async withdrawal => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-local-history-'));
        const initial = Date.UTC(2025, 0, 1);
        const firstNotice = initial + 23 * dayMs;
        const secondNotice = initial + 53 * dayMs;
        let time = initial;
        let firstNever = false;
        let secondAvailable = true;
        const notices: Array<number | null> = [];
        function source(sourceKey: string, days: number, never: () => boolean): LocalHistorySource {
            return {
                key: { agentId: 'fixture', sourceKey }, label: sourceKey, storage: 'files',
                async listMetadata() { return []; },
                async describe() { return []; },
                retention: {
                    async read() {
                        const persistsForever = never();
                        return { currentDays: persistsForever ? null : days, never: persistsForever, defaultDays: days, minDays: 1, neverDays: 36500, presets: [days], writable: true };
                    },
                },
                async keep() { return { activityMs: initial, touchedMtimeMs: initial }; },
            };
        }
        const first = source('first', 30, () => firstNever);
        const second = source('second', 60, () => false);
        const firstItem = { source: first.key, remoteSessionId: 'first-session' };
        const secondItem = { source: second.key, remoteSessionId: 'second-session' };
        const deps = {
            machineId: 'machine', activeServerDir: directory, now: () => time,
            discover: async () => secondAvailable ? [first, second] : [first],
            publishKeptDueAtMs: (notice: number | null) => { notices.push(notice); },
        };
        try {
            const service = createLocalHistoryService(deps);
            await service.keep({ items: [firstItem, secondItem] });
            expect(notices).toEqual([firstNotice]);

            const restarted = createLocalHistoryService({ ...deps, initialKeptDueAtMs: firstNotice });
            time = firstNotice;
            secondAvailable = false;
            if (withdrawal === 'never') {
                firstNever = true;
                await restarted.due();
            } else {
                await restarted.letGo({ items: [firstItem] });
            }
            expect((await restarted.status({})).keptDueAtMs).toBe(secondNotice);
            expect(notices).toEqual([firstNotice, secondNotice]);
        } finally {
            await rm(directory, { force: true, recursive: true });
        }
    });

    it('reads independent due sources in one wave and returns both kept sessions', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-local-history-'));
        const keptSessionsFile = join(directory, 'kept.json');
        const now = 100 * dayMs;
        const activityMs = now - 27 * dayMs;
        const firstStarted = createDeferred();
        const releaseFirst = createDeferred();
        const reads: string[] = [];
        function source(sourceKey: string): LocalHistorySource {
            return {
                key: { agentId: 'fixture', sourceKey }, label: sourceKey, storage: 'files',
                async listMetadata() { throw new Error('Due must read kept locators only'); },
                async describe(candidates) {
                    reads.push(sourceKey);
                    if (sourceKey === 'first') {
                        firstStarted.resolve();
                        await releaseFirst.promise;
                    }
                    return candidates.map(({ remoteSessionId }) => ({
                        remoteSessionId, exists: true, paths: [], mtimeMs: activityMs, sizeBytes: 10, subagentTranscripts: null,
                    }));
                },
                retention: {
                    async read() {
                        return { currentDays: 30, never: false, defaultDays: 30, minDays: 1, neverDays: 36500, presets: [30], writable: true };
                    },
                },
            };
        }
        const sources = [source('first'), source('second')];
        await writeFile(keptSessionsFile, JSON.stringify({ v: 1, records: sources.map(({ key }) => ({
            ...key, remoteSessionId: key.sourceKey, activityMs, keptMs: now - dayMs,
            touchedMtimeMs: activityMs, noticeAtMs: now - 4 * dayMs,
        })) }), { mode: 0o600 });
        const service = createLocalHistoryService({
            machineId: 'machine', activeServerDir: directory, keptSessionsFile,
            discover: async () => sources, now: () => now, publishKeptDueAtMs() {},
        });
        const due = service.due();
        try {
            await Promise.race([firstStarted.promise, due]);
            const startedWhileHeld = [...reads];
            releaseFirst.resolve();
            const result = await due;
            expect(result.rows.map(row => row.remoteSessionId)).toEqual(['first', 'second']);
            expect(reads).toEqual(['first', 'second']);
            expect(startedWhileHeld).toEqual(['first', 'second']);
        } finally {
            releaseFirst.resolve();
            await due.catch(() => {});
            service.dispose();
            await rm(directory, { force: true, recursive: true });
        }
    });

    it.each(['retention', 'description'] as const)('returns healthy due rows and preserves refused reminders when %s is unavailable', async refusal => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-local-history-'));
        const keptSessionsFile = join(directory, 'kept.json');
        const nativeDir = join(directory, 'native');
        const config = join(nativeDir, 'retention');
        await mkdir(nativeDir);
        await writeFile(config, '30');
        const now = 100 * dayMs;
        const unavailable = new ExternalSessionProviderFailureError({
            code: 'agent_unavailable', operation: refusal, message: 'Provider is offline', retryable: true,
        });
        let online = true;
        const publish = vi.fn<(notice: number | null) => void>();
        const sources: LocalHistorySource[] = ['healthy', 'offline'].map(sourceKey => ({
            key: { agentId: 'fixture', sourceKey }, label: sourceKey, storage: 'files',
            async listMetadata() { throw new Error('Due must read kept locators only'); },
            async describe(candidates) {
                if (!online && sourceKey === 'offline' && refusal === 'description') throw unavailable;
                return candidates.map(({ remoteSessionId }) => ({
                    remoteSessionId, exists: true, paths: [],
                    mtimeMs: now - (remoteSessionId.endsWith('expired') ? 31 : 27) * dayMs,
                    sizeBytes: 10, subagentTranscripts: null,
                }));
            },
            retention: {
                async read() {
                    if (!online && sourceKey === 'offline' && refusal === 'retention') throw unavailable;
                    return { currentDays: sourceKey === 'offline' ? Number(await readFile(config, 'utf8')) : 30,
                        never: false, defaultDays: 30, minDays: 1, neverDays: 36500, presets: [30], writable: true,
                        ...(sourceKey === 'offline' ? { watchPaths: [config] } : {}) };
                },
            },
        }));
        const records = sources.flatMap(({ key }) => [27, 31].map(days => ({
            ...key, remoteSessionId: key.sourceKey + (days === 31 ? '-expired' : ''),
            activityMs: now - days * dayMs, touchedMtimeMs: now - days * dayMs,
            keptMs: now - days * dayMs, noticeAtMs: now - (days - 23) * dayMs,
        })));
        await writeFile(keptSessionsFile, JSON.stringify({ v: 1, records }), { mode: 0o600 });
        const service = createLocalHistoryService({
            machineId: 'machine', activeServerDir: directory, keptSessionsFile,
            discover: async () => sources, now: () => now, publishKeptDueAtMs: publish,
        });
        try {
            await service.refreshKeptNotices();
            await vi.waitFor(() => expect(vi.mocked(watch).mock.calls.some(([path]) => path === nativeDir)).toBe(true));
            online = false;
            await expect(service.due()).resolves.toMatchObject({
                rows: [{ remoteSessionId: 'healthy' }], incomplete: true,
            });
            expect(JSON.parse(await readFile(keptSessionsFile, 'utf8')).records).toEqual([
                expect.objectContaining({ remoteSessionId: 'healthy' }), ...records.filter(record => record.sourceKey === 'offline'),
            ]);
            online = true;
            await writeFile(config, '20');
            await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith(now - 18 * dayMs));
            await writeFile(config, '30');
            await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith(now - 8 * dayMs));
            const recovered = await service.due();
            expect(recovered.rows.map(row => row.remoteSessionId)).toEqual(['healthy', 'offline']);
            expect(recovered).not.toHaveProperty('incomplete');
        } finally {
            service.dispose();
            await rm(directory, { force: true, recursive: true });
        }
    });

    it('checks only due locators after restart and drops a keep after native activity', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-local-history-'));
        const logPath = join(directory, 'session.jsonl');
        const keptSessionsFile = join(directory, 'kept.json');
        try {
            const old = new Date('2025-01-01T00:00:00.000Z');
            const initial = old.getTime() + 90 * dayMs;
            let time = initial;
            let sourceAvailable = true;
            let discoveries = 0;
            let censuses = 0;
            let retentionReads = 0;
            let dueLocatorReads = 0;
            await writeFile(logPath, '{"fixture":true}\n');
            await utimes(logPath, old, old);
            const notices: Array<number | null> = [];
            const source: LocalHistorySource = {
                key: { agentId: 'fixture', sourceKey: 'native' }, label: 'Fixture', storage: 'files',
                async listMetadata() {
                    censuses++;
                    return [{ remoteSessionId: 'session', updatedAtMs: old.getTime() }];
                },
                async describe(candidates, _signal, includeCompanions) {
                    dueLocatorReads++;
                    expect(includeCompanions).toBe(false);
                    expect(candidates).toEqual([{ remoteSessionId: 'session', linkData: { project: 'fixture' } }]);
                    const current = await stat(logPath);
                    return [{
                        remoteSessionId: 'session', exists: true, paths: [logPath],
                        mtimeMs: current.mtimeMs, sizeBytes: current.size, subagentTranscripts: null,
                    }];
                },
                retention: {
                    async read() {
                        retentionReads++;
                        return { currentDays: 30, never: false, defaultDays: 30, minDays: 1, neverDays: 36500, presets: [30, 90], writable: true };
                    },
                },
                async keep() {
                    const before = await stat(logPath);
                    await utimes(logPath, before.atime, new Date(time));
                    return { activityMs: before.mtimeMs, touchedMtimeMs: (await stat(logPath)).mtimeMs, linkData: { project: 'fixture' } };
                },
            };
            const deps = {
                machineId: 'machine', activeServerDir: directory, keptSessionsFile, now: () => time,
                discover: async () => {
                    discoveries++;
                    return sourceAvailable ? [source] : [];
                },
                publishKeptDueAtMs: async (notice: number | null) => { notices.push(notice); },
            };
            const service = createLocalHistoryService(deps);
            expect(await service.keep({ items: [{ source: source.key, remoteSessionId: 'session' }] })).toEqual({ changed: 1 });
            expect(await readFile(logPath, 'utf8')).toBe('{"fixture":true}\n');
            const expectedNotice = initial + 23 * dayMs;
            expect(notices).toEqual([expectedNotice]);
            // Older local records carried only the published machine-wide timestamp.
            await writeFile(keptSessionsFile, JSON.stringify({ v: 1, records: [{
                ...source.key, remoteSessionId: 'session', activityMs: old.getTime(), keptMs: initial,
                touchedMtimeMs: (await stat(logPath)).mtimeMs, linkData: { project: 'fixture' },
            }] }));
            const restarted = createLocalHistoryService({ ...deps, initialKeptDueAtMs: expectedNotice });
            expect(await restarted.due()).toEqual({ rows: [] });
            time = expectedNotice;
            sourceAvailable = false;
            expect(await restarted.due()).toEqual({ rows: [], incomplete: true });
            expect((await restarted.status({})).keptDueAtMs).toBe(expectedNotice);
            sourceAvailable = true;
            expect((await restarted.status({})).keptDueAtMs).toBe(expectedNotice);
            expect(await restarted.due()).toMatchObject({ rows: [{
                remoteSessionId: 'session', kept: true, updatedAtMs: old.getTime(), leavesAtMs: initial + 30 * dayMs,
            }] });
            expect(censuses).toBe(0);
            discoveries = 0;
            retentionReads = 0;
            dueLocatorReads = 0;
            const [status, due] = await Promise.all([restarted.status({ includeTotals: true }), restarted.due()]);
            expect(due.rows.map(row => row.remoteSessionId)).toEqual(['session']);
            expect(dueLocatorReads).toBe(1);
            expect(status).toMatchObject({
                sources: [{ source: source.key, count: 1 }],
                keptDueAtMs: expectedNotice,
                leavingSoonCount: 1,
            });
            expect(discoveries).toBe(2);
            expect(censuses).toBe(1);
            expect(retentionReads).toBe(2);
            await utimes(logPath, new Date(time), new Date(time));
            expect(await restarted.due()).toEqual({ rows: [] });
            expect(notices).toEqual([expectedNotice, null]);
        } finally {
            await rm(directory, { force: true, recursive: true });
        }
    });
});
